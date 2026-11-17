/**
 * The usage corpus of step 3.3f (V0): what the callers record as token usage and cost, which fields they add to a request for OpenRouter,
 * which transport and which warnings they choose for Ollama, and what a plain `chat()` puts into an Anthropic-protocol body, as 3.3e left it.
 *
 * It covers what corpus.json (3.3a) does not record and step 3.3f moves: the behaviour that was keyed on a provider's NAME
 * (`providerId === 'openrouter' | 'ollama' | 'google' | 'anthropic'`) and goes to its `kind` (SCHEMA 6), and the native `system` (SCHEMA 21 #6).
 *
 * A case is (kind, provider, model, class, scenario). Running it drives the REAL callers (`chat`, `agentChat`, `agentChatFallback`,
 * `runAgent`, and through them `agentStream`) against a config store in a private map, a fake network (corpusMocks.ts, usageMocks.ts) and
 * invented keys, and records FACTS, not struct fields: every call of `recordTokenUsage` (usage, model, provider, reported cost: the mock
 * stores the arguments), the requests that left (transport, URL, body with long strings hashed), the calls of the native Ollama transport,
 * the text a run streamed, and how the call ended. usage.json holds the cells recorded from the 3.3e callers (HEAD 8c56370); usage.test.ts
 * compares the live cells.
 *
 * Kinds:
 *   use     provider x stored protocol x (path, form) x shape of the reply's `usage`: how many records, which ones, with which cost
 *   body    the request body of chat / agent / fallback with and without OpenRouter preferences set (usage:{include:true}, provider)
 *   ollama  native transport on/off x path x network up/down: which transport, which arguments, which error text
 *   warn    runAgent over Ollama and over the others with models of different size: the "Model too small" warning
 *   anth    chat() on the Anthropic protocol over histories without and with `system` messages (system field, cache_control, messages),
 *           and the agent turn as a control
 *
 * What the matrix leaves out on purpose (also in the 3.3f report): the full cross of shape x path is run for all 24 providers; the 7 unknown
 * and prototype ids get four shapes on four paths (nothing leaves for them: they have no address), the Responses protocol (3.3d), models other than one per provider (the request corpus of 3.3a crosses
 * models), the Mac, real keys (invented ones only), model-list requests (3.5).
 */
import { vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chat } from '../../api/index';
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { runAgent } from '../../utils/agent';
import { config } from '../../config/index';
import { legacyCatalogueForGolden } from '../../config/providers';
import { FAKE_KEY, resetState, state as netState } from './corpusMocks';
import { leaveCell, migrateCell } from './migratedRoute';
import { migratedTemperature } from '../../config/temperature';
import { keyState, rateState } from './identityState';
import { usageState, resetUsageState } from './usageState';
import { ANTHROPIC_SHAPES, OPENAI_SHAPES, answerWith, usageFetch } from './usageMocks';
export { keyState, rateState };

export type Kind = 'use' | 'body' | 'ollama' | 'warn' | 'anth';

export interface USpec {
  kind: Kind;
  provider: string;
  model: string;
  /** Informational class of the provider; allowances do not trust it. */
  cls: string;
  scenario: string;
}

export const keyOf = (s: USpec): string => JSON.stringify([s.kind, s.provider, s.model, s.cls, s.scenario]);
export function specOf(key: string): USpec {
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
  spec: USpec;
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
export const PROBE_PROVIDERS: readonly string[] = ['no-such-provider', '', ...PROTOTYPE_PROVIDERS];
export const ALL_PROVIDERS: readonly string[] = [...PROVIDER_IDS, ...PROBE_PROVIDERS];
export const clsOf = (id: string): string => (PROVIDER_IDS.includes(id) ? 'catalogue' : PROTOTYPE_PROVIDERS.includes(id) ? 'prototype' : 'unknown');
/** The providers whose file has an entry for the Anthropic protocol. */
export const OFFERS_ANTHROPIC: readonly string[] = PROVIDER_IDS.filter((id) => Boolean(CAT.providers[id].protocols.anthropic));
/** The providers that get the full cross of shapes and forms: all 24 (the run takes under a second, so there is no reason to thin them out). */
export const FULL_PROVIDERS: readonly string[] = PROVIDER_IDS;

export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? store[key] : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => { store[key] = value; }) as never);
  vi.stubGlobal('fetch', usageFetch);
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

function reset(values: Record<string, unknown> = {}): void {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, {
    language: 'en', maxTokens: 4096, temperature: 0.7, reasoningEffort: 'auto', apiTimeout: 30000, openaiWireApi: 'chat',
    ollamaNativeApi: false, ollamaNumCtx: 0, ollamaKeepAlive: '', ...values,
  });
  // step 3.6b O3: the cells were recorded with the 3.x default temperature 0.7; a 3.x user runs 4.0 after its one-shot migration (config/temperature.ts)
  store.temperature = migratedTemperature(store.temperature);
  keyState.on = false;
  keyState.map = {};
  rateState.calls = 0;
  resetState();
  resetUsageState();
  for (const name of ENV_NAMES) delete process.env[name];
  migrateCell(); // step 3.6a O11: a cell with a 3.x address override runs as a migrated user runs (migratedRoute.ts)
}

async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | string> {
  try {
    return await fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
  }
}

export const modelOf = (provider: string): string => (hasOwn(CAT.providers, provider) ? CAT.providers[provider].models[0]?.id ?? 'zzz-no-such-model' : 'gpt-5.5');

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];
const PATHS = ['chat', 'chatS', 'agent', 'agentS', 'fallback', 'fallbackS'] as const;
type Path = (typeof PATHS)[number];

/** Histories for the Anthropic body cells: with and without `system` messages, odd orders. */
export const HISTORIES: Readonly<Record<string, { role: 'user' | 'assistant' | 'system'; content: string }[]>> = {
  empty: [],
  'user-assistant': [{ role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }],
  'sys-start': [{ role: 'system', content: 'S1' }, { role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }],
  'sys-mid': [{ role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }, { role: 'system', content: 'S1' }, { role: 'user', content: 'U2' }],
  'sys-end': [{ role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }, { role: 'system', content: 'S1' }],
  'sys-two': [{ role: 'system', content: 'S1' }, { role: 'user', content: 'U1' }, { role: 'system', content: 'S2' }],
  'sys-only': [{ role: 'system', content: 'S1' }],
  'assistant-first': [{ role: 'assistant', content: 'A1' }, { role: 'user', content: 'U1' }],
  'user-user': [{ role: 'user', content: 'U1' }, { role: 'user', content: 'U2' }],
};
const HISTORY_LABELS = Object.keys(HISTORIES);

/** The requests the fake network saw, reduced to what this step moves: transport, URL, body (headers are the address corpus's). */
function requestCells(): unknown[] {
  return netState.requests.map((r) => ({ via: r.via, url: r.url, body: r.body }));
}

/** What a body says about `system`, `cache_control` and the roles of `messages`, COUNTED (never `toContain`). */
export function factsOf(requestBody: unknown): Record<string, unknown> {
  const body = (requestBody !== null && typeof requestBody === 'object' ? requestBody : {}) as Record<string, unknown>;
  const system = body.system;
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: unknown }[]) : [];
  return {
    system: Array.isArray(system) ? `blocks:${system.length}` : typeof system === 'string' ? 'string' : 'absent',
    cacheControls: JSON.stringify(body).split('"cache_control"').length - 1,
    roles: messages.map((m) => String(m.role)).join(','),
    messages: messages.length,
  };
}
const bodyFacts = (): unknown[] => netState.requests.map((r) => factsOf(r.body));

const storedOf = (provider: string, label: string): 'openai' | 'anthropic' => (label === 'anthropic' ? 'anthropic' : 'openai');
const keyFor = (provider: string): Record<string, string> => ({ [provider]: FAKE_KEY });

async function drive(path: Path, runtime: { providerId: string; model: string; protocol: 'openai' | 'anthropic' }, history: { role: 'user' | 'assistant' | 'system'; content: string }[] = []): Promise<unknown> {
  const onChunk = path.endsWith('S') ? () => {} : undefined;
  switch (path) {
    case 'chat': case 'chatS': return chat('hello', history as never, onChunk);
    case 'agent': case 'agentS': return agentChat(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, runtime);
    case 'fallback': case 'fallbackS': return agentChatFallback(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, runtime);
  }
}

const recordedCalls = (): unknown[] => usageState.calls.map((c) => norm(c));

// ---------------------------------------------------------------- the warning of runAgent (kind `warn`)

let projectRoot = '';
export function makeProject(): void {
  projectRoot = mkdtempSync(join(tmpdir(), 'codeep-usage-corpus-'));
  writeFileSync(join(projectRoot, 'a.txt'), 'hello A\n');
}
export function dropProject(): void {
  if (projectRoot) rmSync(projectRoot, { recursive: true, force: true });
  projectRoot = '';
}

// ---------------------------------------------------------------- running a case

export async function runCase(spec: USpec): Promise<Cells> {
  const { kind, provider, scenario } = spec;
  switch (kind) {
    case 'use': {
      // scenario: `<path>|<stored>|<form>|<shape>`
      const [path, storedLabel, form, shape] = scenario.split('|') as [Path, string, string, string];
      const stored = storedOf(provider, storedLabel);
      reset({ provider, model: spec.model, protocol: stored });
      keyState.on = true;
      keyState.map = keyFor(provider);
      const raw = hasOwn(OPENAI_SHAPES, shape) ? OPENAI_SHAPES[shape] : ANTHROPIC_SHAPES[shape];
      answerWith(raw, form);
      let ret: unknown = '<none>';
      const ended = await attemptAsync(async () => { ret = norm(await drive(path, { providerId: provider, model: spec.model, protocol: stored })); return 'ok'; });
      return { ended, ret, n: usageState.calls.length, calls: recordedCalls(), vias: netState.requests.map((r) => `${r.via}:${r.url.split('/').slice(-2).join('/')}`) };
    }
    case 'body': {
      // scenario: `<path>|<stored>|<prefs>`
      const [path, storedLabel, prefs] = scenario.split('|') as [Path, string, string];
      const stored = storedOf(provider, storedLabel);
      reset({ provider, model: spec.model, protocol: stored });
      keyState.on = true;
      keyState.map = keyFor(provider);
      usageState.prefs = prefs === 'set' ? { order: ['up-a', 'up-b'], allow_fallbacks: false } : null;
      let ret: unknown = '<none>';
      const ended = await attemptAsync(async () => { ret = norm(await drive(path, { providerId: provider, model: spec.model, protocol: stored })); return 'ok'; });
      return { ended, ret, requests: requestCells(), prefsAsked: usageState.prefsAsked };
    }
    case 'ollama': {
      // scenario: `<path>|<native on/off>|<net up/down>|<ctx settings>|<ollamaUrl>`
      const [path, native, net, ctx, url] = scenario.split('|') as [Path, string, string, string, string];
      reset({
        provider, model: spec.model, protocol: 'openai', ollamaNativeApi: native === 'on',
        ...(ctx === 'set' ? { ollamaNumCtx: 2048, ollamaKeepAlive: '10m' } : {}),
        ...(url === 'custom' ? { ollamaUrl: 'http://h:1/' } : {}),
      });
      keyState.on = true;
      keyState.map = keyFor(provider);
      usageState.failNetwork = net === 'down';
      answerWith(OPENAI_SHAPES.plain, 'sse');
      let ret: unknown = '<none>';
      const ended = await attemptAsync(async () => { ret = norm(await drive(path, { providerId: provider, model: spec.model, protocol: 'openai' })); return 'ok'; });
      return { ended, ret, native: norm(usageState.native), calls: recordedCalls(), requests: requestCells() };
    }
    case 'warn': {
      // scenario: `<model>`: runAgent answers once with text and no tool call
      const model = scenario;
      // a provider that offers only the Anthropic protocol (`anthropic`) runs on it: on the other one every request fails and runAgent retries (seconds)
      const stored = provider === 'anthropic' ? 'anthropic' : 'openai';
      reset({ provider, model, protocol: stored, agentMaxIterations: 3, agentMaxDuration: 5, agentAutoReview: false });
      keyState.on = true;
      keyState.map = keyFor(provider);
      answerWith(stored === 'anthropic' ? ANTHROPIC_SHAPES['a-plain'] : OPENAI_SHAPES.plain, 'json');
      const streamed: string[] = [];
      let result: unknown = '<none>';
      const ended = await attemptAsync(async () => {
        const ctx = { root: projectRoot, name: 'p', type: 'node', structure: '', keyFiles: [], fileCount: 0, summary: '' } as never;
        const r = await runAgent('hi', ctx, {
          autoVerify: false, usePlanning: false, maxIterations: 3, onChunk: (c: string) => { streamed.push(c); },
          modelOverride: { providerId: provider, model, protocol: stored },
        });
        result = norm({ success: r.success, iterations: r.iterations, final: r.finalResponse, error: r.error });
        return 'ok';
      });
      const warnings = streamed.filter((c) => c.includes('Model too small'));
      return { ended, result, warnings, streamed: streamed.join('').length, requests: netState.requests.length, calls: recordedCalls() };
    }
    case 'anth': {
      // scenario: `<path>|<stored>|<history>`
      const [path, storedLabel, history] = scenario.split('|') as [Path, string, string];
      const stored = storedOf(provider, storedLabel);
      reset({ provider, model: spec.model, protocol: stored });
      keyState.on = true;
      keyState.map = keyFor(provider);
      answerWith(stored === 'anthropic' ? ANTHROPIC_SHAPES['a-plain'] : OPENAI_SHAPES.plain, 'sse');
      let ret: unknown = '<none>';
      const ended = await attemptAsync(async () => { ret = norm(await drive(path, { providerId: provider, model: spec.model, protocol: stored }, HISTORIES[history])); return 'ok'; });
      return { ended, ret, requests: requestCells(), facts: bodyFacts(), calls: recordedCalls() };
    }
  }
}

// ---------------------------------------------------------------- the matrix

export function enumerateCases(): USpec[] {
  const out: USpec[] = [];
  const seen = new Set<string>();
  const push = (kind: Kind, provider: string, model: string, cls: string, scenario: string) => {
    const spec = { kind, provider, model, cls, scenario };
    if (!seen.has(keyOf(spec))) { seen.add(keyOf(spec)); out.push(spec); }
  };
  const openaiShapes = Object.keys(OPENAI_SHAPES);
  const reducedShapes = ['plain', 'gap', 'cost-num', 'cost-inf'];
  const pairs: [Path, string][] = [
    ['chat', 'json'], ['chatS', 'sse'], ['chatS', 'sse2'], ['agent', 'json'], ['agentS', 'sse'], ['agentS', 'sse2'],
    ['fallback', 'json'], ['fallbackS', 'sse'], ['fallbackS', 'sse2'],
  ];
  const reducedPairs: [Path, string][] = [['chat', 'json'], ['chatS', 'sse'], ['agent', 'json'], ['agentS', 'sse']];
  for (const id of ALL_PROVIDERS) {
    const cls = clsOf(id);
    const model = modelOf(id);
    const full = FULL_PROVIDERS.includes(id);
    if (id !== 'anthropic') {
      for (const shape of full ? openaiShapes : reducedShapes) {
        for (const [path, form] of full ? pairs : reducedPairs) push('use', id, model, cls, `${path}|openai|${form}|${shape}`);
      }
    }
    if (OFFERS_ANTHROPIC.includes(id)) {
      for (const shape of Object.keys(ANTHROPIC_SHAPES)) {
        for (const [path, form] of pairs) push('use', id, model, cls, `${path}|anthropic|${form}|${shape}`);
      }
    }
    // the body: preferences set and not set, on every path
    for (const prefs of ['none', 'set']) {
      for (const path of ['chat', 'chatS', 'agent', 'agentS', 'fallback'] as Path[]) {
        if (id !== 'anthropic') push('body', id, model, cls, `${path}|openai|${prefs}`);
        if (OFFERS_ANTHROPIC.includes(id)) push('body', id, model, cls, `${path}|anthropic|${prefs}`);
      }
    }
    // the Ollama transport: native on and off, network up and down; the settings only where they can matter
    for (const path of ['chat', 'chatS', 'agent', 'agentS'] as Path[]) {
      for (const net of ['up', 'down']) {
        if (id === 'ollama') {
          for (const native of ['off', 'on']) {
            push('ollama', id, model, cls, `${path}|${native}|${net}|none|default`);
            if (native === 'on') push('ollama', id, model, cls, `${path}|on|${net}|set|default`);
            if (net === 'down' && (path === 'chat' || path === 'chatS')) push('ollama', id, model, cls, `${path}|${native}|down|none|custom`);
          }
        } else {
          push('ollama', id, model, cls, `${path}|on|${net}|none|default`);
        }
      }
    }
    // the warning of runAgent: one small Ollama-sized model for every provider that can be asked (an unknown one fails and runAgent retries it)
    if (PROVIDER_IDS.includes(id)) push('warn', id, 'llama3.2:3b', cls, 'llama3.2:3b');
    // Anthropic-protocol bodies over the histories
    if (OFFERS_ANTHROPIC.includes(id)) {
      for (const history of HISTORY_LABELS) {
        push('anth', id, model, cls, `chat|anthropic|${history}`);
        push('anth', id, model, cls, `chatS|anthropic|${history}`);
      }
      push('anth', id, model, cls, 'agent|anthropic|empty');
      push('anth', id, model, cls, 'fallback|anthropic|empty');
    }
    // the same histories on the OpenAI protocol (K6b does not apply there)
    if (id !== 'anthropic' && (FULL_PROVIDERS.includes(id) || PROBE_PROVIDERS.includes(id))) {
      for (const history of ['empty', 'sys-start', 'sys-mid']) push('anth', id, model, cls, `chat|openai|${history}`);
    }
  }
  // sessionTitles-shaped call on the Anthropic protocol for the providers that offer it is in the loop above (`sys-only`, `sys-start`);
  // the models of the Ollama warning: size around the limit of 7B, and names without a size
  for (const model of ['qwen3:14b', 'tiny', 'phi:0.5b', 'qwen2.5-coder:7b', 'gemma:2.5b', 'x:6.99b', 'x:7b', '1.5B-chat', 'mistral', 'llama3.2:1b-instruct']) {
    push('warn', 'ollama', model, 'catalogue', model);
  }
  return out;
}
