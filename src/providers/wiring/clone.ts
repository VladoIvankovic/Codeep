/**
 * The clone proof of step 3.5a (V1): the CLI does not care WHICH ID a provider has.
 *
 * Until step 3.4 the claim "behaviour depends on the provider's `kind`, its protocols and the entries of its file, not on its name" was proven for the 24
 * built-in providers only, against the 3.14.0 callers (the corpora of 3.3a to 3.4). That says nothing about a provider a user writes into `providers.json`:
 * a place that still branches on a name, or reads a table keyed by id, would work for the 24 and silently do something else for the 25th. This file is the
 * test of that claim, and it is a PROPERTY, not a recording:
 *
 *   For every built-in provider P, the same document under the id `clone-P` (cloneSource.ts) must give an IDENTICAL request: URL, method, headers (names
 *   and values, the key masked), the body byte for byte, how the call ended (class, status and text up to the id), how many times the rate limiter was
 *   asked, how many requests were made (the retries), the usage that was recorded, the timers that were armed, and the limits the registry resolves.
 *
 * Two runs, one per id, in the same process with the same model, key, stored protocol, environment and state; nothing is stored. A difference is a hidden
 * dependence on the id (or a bug of the harness, which the non-vacuity checks and the mutants of clone.test.ts guard against).
 *
 * Exceptions, each explicit and each tested on its own (clone.test.ts):
 *   - the NAME in the system prompt's identity sentence (`via Z.AI` against `via clone-z.ai`): both sides are rewritten to `via <NAME>` before comparing, and
 *     nothing else of the body is rewritten. The raw difference is counted and reported (it is what step 3.5a N6 removes);
 *   - the id in the text of an error and in the provider argument of a usage record: `clone-P` is read as `P` there, nowhere else;
 *   - the environment variable of a clone is approved explicitly, because automatic approval exists for the built-in templates only (SCHEMA 16.3);
 *   - the three overrides keyed by id in `resolveBaseUrl` (`ollama` <- `ollamaUrl`, `custom` <- `customBaseUrl`, `openai` <- OPENAI_BASE_URL): a clone does
 *     NOT receive them (3.6 moves them into the files). No compared scenario sets one; clone.test.ts proves the clone does not receive them.
 *
 * The harness drives the REAL callers (`chat`, `agentChat`, `agentChatFallback`, `planTasks`, `validateApiKey`, `runAgent`) against a config store that
 * lives in a private map, the REAL key store over a fake keychain (keysMocks.ts), and a fake network that keeps the raw request (cloneMocks.ts).
 */
import { vi } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chat, validateApiKey } from '../../api/index';
import { forgetLearned, onLearnedNotice } from '../../api/selfCorrection';
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { runAgent } from '../../utils/agent';
import { planTasks } from '../../utils/taskPlanner';
import { approveEnvKey, clearApiKey, config, keyOriginOf, setApiKey } from '../../config/index';
import { providerFor } from '../../config/providerRegistry';
import { FAKE_KEY } from './corpusMocks';
import { rateState } from './identityState';
import { resetKeyring } from './keysMocks';
import { net, resetNet, cloneFetch } from './cloneMocks';
import { usageState, resetUsageState } from './usageState';
import { ANTHROPIC_SHAPES, OPENAI_SHAPES, openaiJson, openaiSse, anthropicJson, anthropicSse } from './usageMocks';
import type { FakeResponse } from './corpusMocks';
import { baseIdOf, cloneId, isCloneId } from './cloneSource';

export type Path = 'chat' | 'chatS' | 'agent' | 'agentS' | 'fallback' | 'fallbackS' | 'planner' | 'validate' | 'run';
export type KeyState = 'stored' | 'env' | 'env-unapproved' | 'none' | 'unsendable';
export type NetState = 'ok' | '401' | '400-temp' | '400-tools' | '500' | 'down';

export interface Scenario {
  path: Path;
  stored: 'openai' | 'anthropic';
  model: string;
  key: KeyState;
  net: NetState;
  /** `openaiWireApi`: auto, chat or responses. */
  wire: 'auto' | 'chat' | 'responses';
  /** A name of OPENAI_SHAPES / ANTHROPIC_SHAPES (the `usage` of the answer), or '' for the plain default answer. */
  shape: string;
  /** Whether the OpenRouter routing preferences are set. */
  prefs: boolean;
  /** `ollamaNativeApi`. */
  native: boolean;
  /** The history of a plain chat. */
  history: 'empty' | 'system' | 'assistant-first';
}

export const BASE_SCENARIO: Scenario = { path: 'chat', stored: 'openai', model: '', key: 'stored', net: 'ok', wire: 'auto', shape: '', prefs: false, native: false, history: 'empty' };
export const scenarioKey = (s: Scenario): string => JSON.stringify([s.path, s.stored, s.model, s.key, s.net, s.wire, s.shape, s.prefs, s.native, s.history]);

export type Cells = Record<string, unknown>;

// ---------------------------------------------------------------- comparison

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

export interface Difference { field: string; original: unknown; clone: unknown }

/** Field-level differences between two cell trees, sorted by field. */
export function differ(original: Cells, clone: Cells): Difference[] {
  const a = flatten(original);
  const b = flatten(clone);
  const out: Difference[] = [];
  for (const field of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (a[field] !== b[field]) out.push({ field, original: a[field] ?? '<absent>', clone: b[field] ?? '<absent>' });
  }
  return out;
}

/** JSON-safe copy: numbers that JSON cannot write, functions and exotic objects become text. */
export function norm(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
  if (typeof value === 'function') return '<function>';
  if (Array.isArray(value)) return value.map(norm);
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(value)) Object.defineProperty(out, k, { value: norm((value as Record<string, unknown>)[k]), enumerable: true, writable: true, configurable: true });
      return out;
    }
    return '<object>';
  }
  return value === undefined ? '<undefined>' : value;
}

// ---------------------------------------------------------------- the two rewrites that are allowed

/**
 * The identity sentence names the provider: `... via Z.AI. If asked which model ...` in a plain chat and `(via z.ai). If asked ...` in an agent prompt. Both
 * forms are rewritten to `<NAME>`; nothing else of a body is touched. Returns the rewritten text.
 */
export function maskIdentityName(body: string): string {
  return body
    .replace(/ via (.*?)\. If asked which model or provider you are/g, ' via <NAME>. If asked which model or provider you are')
    .replace(/\(via ([^)]*)\)\. If asked which model or provider you are/g, '(via <NAME>). If asked which model or provider you are');
}

/** `clone-P` read as `P` in free text (an error message). */
export function declone(text: string, baseId: string): string {
  return text.split(cloneId(baseId)).join(baseId);
}

function mapStrings(value: unknown, f: (text: string) => string): unknown {
  if (typeof value === 'string') return f(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, f));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value)) Object.defineProperty(out, k, { value: mapStrings((value as Record<string, unknown>)[k], f), enumerable: true, writable: true, configurable: true });
    return out;
  }
  return value;
}

/** The cells of a CLONE run, with the id read as the base id where (and only where) the exceptions allow it. */
export function readAsOriginal(cells: Cells, baseId: string): Cells {
  const out: Cells = { ...cells };
  for (const field of ['ended', 'ret', 'notices', 'streamed', 'result']) if (field in out) out[field] = mapStrings(out[field], (t) => declone(t, baseId));
  if (Array.isArray(out.usage)) out.usage = (out.usage as unknown[][]).map((call) => call.map((arg, i) => (i === 2 && typeof arg === 'string' ? declone(arg, baseId) : arg)));
  return out;
}

/** Both sides get the identity name masked in every request body. */
export function maskedBodies(cells: Cells): Cells {
  if (!Array.isArray(cells.requests)) return cells;
  return { ...cells, requests: (cells.requests as { body: string }[]).map((r) => ({ ...r, body: maskIdentityName(r.body) })) };
}

// ---------------------------------------------------------------- harness set-up

/** The private configuration store the spies read and write (tests of this suite set settings through it). */
export const harnessStore: Record<string, unknown> = {};
const store = harnessStore;

/** Further variable names a test sets (the `envKey` of a synthetic provider): cleared with the others before and after every run. */
export const extraEnvNames = new Set<string>();

/** The environment variables the providers read, plus the ones that change a request; cleared for a run so a developer's shell cannot change a case. */
function envNames(): string[] {
  const names = new Set<string>(['OPENAI_BASE_URL', 'CODEEP_OPENAI_WIRE_API', 'CODEEP_NO_KEY_SYNC', 'CI', ...extraEnvNames]);
  for (const id of ['z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api', 'minimax', 'minimax-api', 'minimax-cn', 'deepseek', 'kimi', 'kimi-api', 'kimi-cn', 'grok', 'qwen', 'qwen-api',
    'qwen-token-plan', 'qwen-cn', 'qwen-cn-api', 'modelscope', 'openai', 'anthropic', 'google', 'openrouter', 'ollama', 'custom']) {
    for (const name of providerFor(id)?.envKey ?? []) names.add(name);
  }
  return [...names];
}

let learned: string[] = [];
let projectRoot = '';
/** A fresh project folder with a fixed NAME per worker (the path is in the agent's prompt, and the two runs of a pair must see the same one). */
export function makeProject(): void {
  // the path is in the agent's prompt: fixed for every run of THIS worker (both runs of a pair), and its own for each worker (two test files run at once)
  projectRoot = join(tmpdir(), `codeep-clone-proof-project-${process.pid}`);
  rmSync(projectRoot, { recursive: true, force: true });
  mkdirSync(projectRoot);
  writeFileSync(join(projectRoot, 'a.txt'), 'hello A\n');
}
/** The folder of the current run's project ('' when none). */
export const projectRootForRuns = (): string => projectRoot;

export function dropProject(): void {
  if (projectRoot) rmSync(projectRoot, { recursive: true, force: true });
  projectRoot = '';
}

/** Installs the spies and the fake network. Call once per test file, before the first run; the returned function undoes them. */
export function setupCloneHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? structuredClone(store[key]) : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => { store[key] = structuredClone(value); }) as never);
  const realSetTimeout = globalThis.setTimeout;
  const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (typeof ms === 'number' && ms >= 1000) net.timers.push(ms);
    return realSetTimeout(fn, ms, ...(rest as []));
  }) as never);
  vi.stubGlobal('fetch', cloneFetch);
  const names = envNames();
  const saved: Record<string, string | undefined> = {};
  for (const name of names) { saved[name] = process.env[name]; delete process.env[name]; }
  const stop = onLearnedNotice((text) => { learned.push(text); });
  return () => {
    stop();
    getSpy.mockRestore();
    setSpy.mockRestore();
    timerSpy.mockRestore();
    vi.unstubAllGlobals();
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
}

const STORE_KEYS = ['apiKeys', 'providerApiKeys', 'apiKey', 'configuredProviderIds', 'configuredProviders', 'approvedEnvKeys', 'keysSecured'];

/** Rejected with a message that names a sampling parameter, as an API does. */
const rejected = (message: string): FakeResponse => ({ status: 400, body: JSON.stringify({ error: { message } }) });

function responderFor(sc: Scenario): ((asked: { url: string; body: Record<string, unknown> | null; stream: boolean }, n: number) => FakeResponse | null) | null {
  const shaped = (asked: { url: string; stream: boolean }): FakeResponse | null => {
    if (sc.shape === '') return null;
    const anthropic = Object.prototype.hasOwnProperty.call(ANTHROPIC_SHAPES, sc.shape);
    const raw = anthropic ? ANTHROPIC_SHAPES[sc.shape] : OPENAI_SHAPES[sc.shape];
    if (asked.url.endsWith('/chat/completions')) return { status: 200, body: asked.stream ? openaiSse(raw, false) : openaiJson(raw) };
    if (asked.url.endsWith('/v1/messages')) return { status: 200, body: asked.stream ? anthropicSse(raw) : anthropicJson(raw) };
    return null;
  };
  switch (sc.net) {
    case 'ok': return sc.shape === '' ? null : (asked) => shaped(asked);
    case '401': return () => ({ status: 401, body: '{"error":{"message":"invalid api key"}}' });
    case '400-temp': return (_asked, n) => (n === 0 ? rejected('temperature is not supported for this model') : null);
    case '400-tools': return (_asked, n) => (n === 0 ? { status: 400, body: '{"error":"tools are not supported"}' } : null);
    case '500': return () => ({ status: 500, body: '{"error":"overloaded"}' });
    case 'down': return null;
  }
}

const HISTORIES: Record<Scenario['history'], { role: 'user' | 'assistant' | 'system'; content: string }[]> = {
  empty: [],
  system: [{ role: 'system', content: 'S1' }, { role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }],
  'assistant-first': [{ role: 'assistant', content: 'A1' }, { role: 'user', content: 'U1' }],
};

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];
const PROJECT = { name: 'proj', type: 'node', structure: '' };

async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | string> {
  try {
    return await fn();
  } catch (error) {
    const e = error as { name?: string; status?: number; message?: string };
    return `throw: ${e?.name ?? 'Error'}${typeof e?.status === 'number' ? ` ${e.status}` : ''} ${String(e?.message ?? error).slice(0, 300)}`;
  }
}

/**
 * Puts the world in a known state: the private configuration (the defaults every run needs, then `values`), an empty keychain, an empty key cache for each of
 * `ids`, no learned omission, the counters at zero, an empty fake network, no usage recorded, none of the environment variables a provider reads. The network
 * and the OpenRouter preferences are set by the caller afterwards.
 */
export async function resetWorld(ids: readonly string[], values: Record<string, unknown>): Promise<void> {
  resetKeyring();
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, {
    language: 'en', maxTokens: 4096, temperature: 0.7, reasoningEffort: 'auto', apiTimeout: 30000, openaiWireApi: 'auto',
    ollamaNativeApi: false, ollamaNumCtx: 0, ollamaKeepAlive: '', ollamaUrl: 'http://localhost:11434', customBaseUrl: '',
    agentMaxIterations: 3, agentMaxDuration: 5, agentAutoReview: false, ...values,
  });
  for (const k of STORE_KEYS) store[k] = k === 'apiKeys' ? {} : k === 'apiKey' ? '' : k === 'keysSecured' ? false : [];
  for (const id of ids) await clearApiKey(id);
  forgetLearned();
  learned = [];
  rateState.calls = 0;
  resetNet();
  resetUsageState();
  for (const name of envNames()) delete process.env[name];
}

/** The text of what a run left behind, the same shape for the clone proof and for the synthetic providers. */
export function collect(ended: unknown, ret: unknown, result: unknown, streamed: readonly string[]): Cells {
  return norm({
    ended, ret, result, streamed: streamed.join(''),
    requests: net.requests, timers: [...new Set(net.timers)].sort((a, b) => a - b),
    rate: rateState.calls, usage: usageState.calls, native: usageState.native, prefsAsked: usageState.prefsAsked,
    notices: [...learned],
  }) as Cells;
}

export const attempt = attemptAsync;

/** Empty the stores and the cache of every id the run may touch, then set the state the scenario names for `id`. */
async function prepare(id: string, sc: Scenario): Promise<void> {
  await resetWorld([id, isCloneId(id) ? baseIdOf(id) : cloneId(id)], {
    openaiWireApi: sc.wire, ollamaNativeApi: sc.native, provider: id, model: sc.model, protocol: sc.stored,
  });
  net.responder = responderFor(sc);
  usageState.failNetwork = sc.net === 'down';
  usageState.prefs = sc.prefs ? { order: ['up-a', 'up-b'], allow_fallbacks: false } : null;
  const origin = keyOriginOf(id);
  if (sc.key === 'stored' || sc.key === 'unsendable') {
    try { await setApiKey(sc.key === 'stored' ? FAKE_KEY : `${FAKE_KEY}\u0001`, id, origin); } catch { /* an address with no origin keeps no key */ }
  }
  if (sc.key === 'env' || sc.key === 'env-unapproved') {
    const variable = providerFor(id)?.envKey[0];
    if (variable !== undefined) {
      process.env[variable] = FAKE_KEY;
      // automatic approval exists for the built-in templates only (SCHEMA 16.3): a clone's variable is approved by the user
      if (sc.key === 'env' && isCloneId(id) && origin !== null) approveEnvKey({ id, origin, variable });
    }
  }
}

/** Runs one scenario for one provider id and returns what it put on the wire and how it ended. */
export async function runScenario(id: string, sc: Scenario): Promise<Cells> {
  await prepare(id, sc);
  const runtime = { providerId: id, model: sc.model, protocol: sc.stored };
  const streamed: string[] = [];
  const onChunk = sc.path.endsWith('S') || sc.path === 'run' ? (chunk: string) => { streamed.push(chunk); } : undefined;
  let ret: unknown = '<none>';
  let result: unknown = '<none>';
  const candidate = sc.key === 'none' ? '' : sc.key === 'unsendable' ? `${FAKE_KEY}\u0001` : FAKE_KEY;
  const ended = await attemptAsync(async () => {
    switch (sc.path) {
      case 'chat': case 'chatS': ret = await chat('hello', HISTORIES[sc.history] as never, onChunk); break;
      case 'agent': case 'agentS': ret = await agentChat(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, runtime); break;
      case 'fallback': case 'fallbackS': ret = await agentChatFallback(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, runtime); break;
      case 'planner': ret = await planTasks('task', PROJECT, runtime); break;
      case 'validate': ret = await validateApiKey(candidate, id); break;
      case 'run': {
        // a project folder of its own for each run: a run writes its progress log into it, and the next run (the clone's) would read it into its prompt
        makeProject();
        try {
          const ctx = { root: projectRoot, name: 'p', type: 'node', structure: '', keyFiles: [], fileCount: 0, summary: '' } as never;
          const r = await runAgent('hi', ctx, { autoVerify: false, usePlanning: false, maxIterations: 3, onChunk, modelOverride: runtime });
          result = { success: r.success, iterations: r.iterations, final: r.finalResponse, error: r.error };
        } finally {
          dropProject();
        }
        break;
      }
    }
    return 'ok';
  });
  return collect(ended, ret, result, streamed);
}

/** One pair: the original and its clone on the same scenario. `raw` is before the identity name is masked, `masked` after. */
export interface PairResult { original: Cells; clone: Cells; raw: Difference[]; differences: Difference[] }

export async function runPair(baseId: string, sc: Scenario): Promise<PairResult> {
  const original = await runScenario(baseId, sc);
  const cloneCells = readAsOriginal(await runScenario(cloneId(baseId), sc), baseId);
  return { original, clone: cloneCells, raw: differ(original, cloneCells), differences: differ(maskedBodies(original), maskedBodies(cloneCells)) };
}

