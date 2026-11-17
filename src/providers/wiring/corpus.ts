/**
 * The request corpus of step 3.3a (A0): what the REAL callers put on the wire, case by case.
 *
 * A case is (path, provider, model, tier, tools, maxTokens, temperature, variant). Running it sets the configuration
 * the callers read (through a spy on `config.get`), starts chat() / agentChat() / agentChatFallback() / planTasks() /
 * validateApiKey() / `/thinking` against the fake network of corpusMocks.ts and returns a SHAPE: the recorded requests
 * (method, URL, header names and values with the key replaced, JSON body with long strings replaced by a hash), the
 * request timeouts the code armed, and how the call ended. corpus.json holds the shapes recorded from the 3.14.0 code
 * (HEAD b4bca62) and corpus.test.ts compares the live shapes with them.
 *
 * What the matrix leaves out on purpose (also in the 3.3a report): the full product (it would be about 40 thousand
 * cases); max_tokens x temperature is crossed only on a representative subset of models; ids that belong to another
 * vendor than the provider (that is SCHEMA 21 #1, proven by the golden test of step 3.2, not by the wiring); streamed
 * answers beyond one model per provider; the Mac.
 *
 * Nothing here imports an old catalogue function. It does import PROVIDERS (to switch Grok to the xAI Responses
 * dialect for the `xai` variant: no provider declares it at HEAD) and `config` (to fake what the user configured).
 *
 * Step 3.3d: the wire of an agent turn is decided from the REGISTRY now, so the `xai` variants declare the dialect there too
 * (declareGrokXaiResponses): the same fiction in both stores, which is what keeps the recorded cases comparable.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { chat, validateApiKey } from '../../api/index';
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { planTasks } from '../../utils/taskPlanner';
import { handleCommand, type AppCommandContext } from '../../renderer/commands';
import { config } from '../../config/index';
import { PROVIDERS } from '../../config/providers';
import { BUILT_IN_SOURCE, currentProviderSource, providerFor, setProviderSource } from '../../config/providerRegistry';
import { familyPatterns, isHiddenEntry, parse, resolveModel } from '../index';
import type { ProviderConfig } from '../index';
import { fakeFetch, resetState, state, type FakeResponse, type RecordedRequest } from './corpusMocks';
import { leaveCell, migrateCell } from './migratedRoute';
import { migratedTemperature } from '../../config/temperature';

export type PathId =
  | 'chat-openai'
  | 'chat-anthropic'
  | 'agent-openai'
  | 'agent-anthropic'
  | 'fallback-openai'
  | 'fallback-anthropic'
  | 'planner-openai'
  | 'planner-anthropic'
  | 'validate'
  | 'thinking';

export type TierName = 'auto' | 'low' | 'medium' | 'high' | 'max';
export const TIER_NAMES: readonly TierName[] = ['auto', 'low', 'medium', 'high', 'max'];

export interface CaseSpec {
  path: PathId;
  provider: string;
  model: string;
  /** The stored `reasoningEffort`. */
  tier: TierName;
  /** Agent paths: whether the tool list is non-empty. */
  tools: 0 | 1;
  /** `config.maxTokens`. */
  maxTokens: number;
  /** `config.temperature` as 3.x stored it (0.7 was its default); runCase applies the 4.0 migration to it (step 3.6b). */
  temperature: number;
  /** '' | wire:chat | wire:responses | proxy | xai | native (Ollama's own API) | stream | err400-tools | `<sub>@<protocol>` for /thinking. */
  variant: string;
}

export const DEFAULT_MAX_TOKENS = 32768;
export const DEFAULT_TEMPERATURE = 0.7;
export const UNKNOWN_PROVIDER = 'no-such-provider';

export const keyOf = (s: CaseSpec): string => JSON.stringify([s.path, s.provider, s.model, s.tier, s.tools, s.maxTokens, s.temperature, s.variant]);
export function specOf(key: string): CaseSpec {
  const [path, provider, model, tier, tools, maxTokens, temperature, variant] = JSON.parse(key) as [PathId, string, string, TierName, 0 | 1, number, number, string];
  return { path, provider, model, tier, tools, maxTokens, temperature, variant };
}

export interface Shape {
  /** Requests, in order. */
  r?: RecordedRequest[];
  /** Request timeouts armed, ascending, no duplicates. */
  t?: number[];
  /** How the call ended: 'ok' or 'throw: <message>'. */
  x?: string;
  /** /thinking: notices and messages. */
  n?: string[];
  m?: string[];
}

// ---------------------------------------------------------------- harness set-up

const overrides: Record<string, unknown> = {};

/** Installs the spies and the fake network. Call once per test file, before the first case; `teardown` undoes them. */
export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in overrides ? overrides[key] : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation((() => undefined) as never);
  const realSetTimeout = globalThis.setTimeout;
  const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (typeof ms === 'number' && ms >= 1000) state.timers.push(ms);
    return realSetTimeout(fn, ms, ...(rest as []));
  }) as never);
  vi.stubGlobal('fetch', fakeFetch);
  const savedEnv = { base: process.env.OPENAI_BASE_URL, wire: process.env.CODEEP_OPENAI_WIRE_API };
  delete process.env.OPENAI_BASE_URL;
  delete process.env.CODEEP_OPENAI_WIRE_API;
  return () => {
    leaveCell();
    getSpy.mockRestore();
    setSpy.mockRestore();
    timerSpy.mockRestore();
    vi.unstubAllGlobals();
    if (savedEnv.base === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = savedEnv.base;
    if (savedEnv.wire === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
    else process.env.CODEEP_OPENAI_WIRE_API = savedEnv.wire;
  };
}

// ---------------------------------------------------------------- running one case

const rejected = (message: string): FakeResponse => ({ status: 400, body: JSON.stringify({ error: { message } }) });

/**
 * Scripted answers for the self-correction tests (retry.test.ts); not part of the recorded matrix. `n` is the index of the
 * request within the case. An answer of null means the default 200 answer.
 */
export const RETRY_SCRIPTS: Record<string, (n: number) => FakeResponse | null> = {
  /** The first request is rejected because of the temperature. */
  'retry:temp': (n) => (n === 0 ? rejected('temperature is not supported for this model') : null),
  /** The first two requests are rejected because of the temperature. */
  'retry:temp-twice': (n) => (n <= 1 ? rejected('temperature is not supported for this model') : null),
  /** Rejected because of top_p, which the CLI never sends. */
  'retry:topp': (n) => (n === 0 ? rejected('top_p is not supported for this model') : null),
  /** Rejected, and the text names two parameters, one of which was sent. */
  'retry:temp-and-topp': (n) => (n === 0 ? rejected('temperature and top_p are not supported for this model') : null),
  /** Rejected because of the temperature, and the text also has the word tools in it. */
  'retry:temp-tools': (n) => (n <= 1 ? rejected('temperature is not supported when tools are present') : null),
  /** The same words behind a 500, which is not a rejection of the request. */
  'retry:temp-500': (n) => (n === 0 ? { status: 500, body: JSON.stringify({ error: { message: 'temperature is not supported for this model' } }) } : null),
  /** Rejected (temperature), the corrected retry hits a 503, the next attempt is rejected for the temperature again, then fine. */
  'retry:temp-503-temp': (n) => (n === 0 || n === 2 ? rejected('temperature is not supported for this model') : n === 1 ? { status: 503, body: '{"error":"overloaded"}' } : null),
  /** Rejected for a reason that names no sampling parameter. */
  'retry:other': (n) => (n === 0 ? rejected('invalid request') : null),
};
const MESSAGES = [{ role: 'user' as const, content: 'hello' }];
const PROJECT = { name: 'proj', type: 'node', structure: '' };

function protocolOf(path: PathId, variant: string): 'openai' | 'anthropic' {
  if (path.endsWith('-anthropic')) return 'anthropic';
  if (path === 'thinking') return variant.endsWith('@anthropic') ? 'anthropic' : 'openai';
  return 'openai';
}

function thinkingContext() {
  const notices: string[] = [];
  const messages: string[] = [];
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
  return { ctx, notices, messages };
}

const STATIC_PARAGRAPH = /Sets how hard the model reasons\..*$/s;

/** Runs one case against the fake network and returns what it put on the wire. */
/**
 * The fiction of the `xai` variants in the registry: Grok has a Responses entry (the address of its chat entry) with the xAI dialect, and
 * the models it lists are the ones `supports.responses` is true for (the 3.x rule was "a model of the catalogue's list"). Built from the
 * provider the registry holds NOW (a test may have patched it), and undone by putting that provider back.
 */
function declareGrokXaiResponses(): () => void {
  const before = providerFor('grok');
  const chat = before?.protocols.find((p) => p.protocol === 'openai-chat');
  if (!before || !chat) return () => {};
  const patched = {
    ...before,
    protocols: [...before.protocols, { protocol: 'openai-responses', baseUrl: chat.baseUrl, responsesDialect: 'xai' }],
    models: { ...before.models, list: before.models.list.map((entry) => (isHiddenEntry(entry) ? entry : { ...entry, supports: { ...entry.supports, responses: true } })) },
  } as unknown as ProviderConfig;
  const install = (grok: ProviderConfig): void => setProviderSource({
    ids: () => BUILT_IN_SOURCE.ids!(),
    displayOrder: () => BUILT_IN_SOURCE.displayOrder!(),
    get: (id) => (id === 'grok' ? grok : BUILT_IN_SOURCE.get(id)),
  });
  // step 3.6a: put back exactly the source that was there (the built-in set, a migrated one of migratedRoute.ts, a test's own), not a new wrapper of the built-in set, so that the
  // next case still sees the built-in set as the built-in set
  const previous = currentProviderSource();
  install(patched);
  return () => setProviderSource(previous);
}

export async function runCase(spec: CaseSpec): Promise<Shape> {
  resetState();
  for (const k of Object.keys(overrides)) delete overrides[k];
  const protocol = protocolOf(spec.path, spec.variant);
  Object.assign(overrides, {
    provider: spec.provider,
    model: spec.model,
    protocol,
    reasoningEffort: spec.tier,
    maxTokens: spec.maxTokens,
    // step 3.6b O3: the case's temperature is a 3.x setting, and a 3.x user runs 4.0 after its one-shot migration (the production rule of
    // config/temperature.ts): the 3.x default 0.7 is not set any more, any other value is the user's
    temperature: migratedTemperature(spec.temperature),
    language: 'en',
    customBaseUrl: 'https://custom.example.test/v1',
  });
  state.toolsOn = spec.tools === 1;

  const savedBase = process.env.OPENAI_BASE_URL;
  const grok = PROVIDERS.grok?.protocols.openai;
  const savedGrok = grok?.responses;
  const variant = spec.variant;
  let undoRegistry: () => void = () => {};
  if (variant === 'wire:chat') overrides.openaiWireApi = 'chat';
  if (variant === 'wire:responses') overrides.openaiWireApi = 'responses';
  if (variant === 'proxy') process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1';
  migrateCell(); // step 3.6a O11: a cell with a 3.x address override runs as a migrated user runs (migratedRoute.ts) (before a variant installs a source of its own)
  if (variant === 'xai' && grok) { grok.responses = { dialect: 'xai' }; undoRegistry = declareGrokXaiResponses(); }
  if (variant === 'native') overrides.ollamaNativeApi = true;
  if (variant === 'xai-forced') {
    // The xAI dialect on the Responses API for ANY id (the switch forced to 'responses'); used by retry.test.ts, not in the matrix.
    if (grok) { grok.responses = { dialect: 'xai' }; undoRegistry = declareGrokXaiResponses(); }
    overrides.openaiWireApi = 'responses';
  }
  if (variant === 'err400-tools') {
    state.responder = (_parsed, n) => (n === 0 ? { status: 400, body: '{"error":"tools are not supported"}' } : null);
  }
  const script = RETRY_SCRIPTS[variant];
  if (script) state.responder = (_parsed, n) => script(n);
  const onChunk = variant === 'stream' ? () => {} : undefined;
  const runtime = { providerId: spec.provider, model: spec.model, protocol };

  let result = 'ok';
  let thinking: ReturnType<typeof thinkingContext> | null = null;
  try {
    switch (spec.path) {
      case 'chat-openai':
      case 'chat-anthropic':
        await chat('hello', [], onChunk);
        break;
      case 'agent-openai':
      case 'agent-anthropic':
        await agentChat(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, runtime);
        break;
      case 'fallback-openai':
      case 'fallback-anthropic':
        await agentChatFallback(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, runtime);
        break;
      case 'planner-openai':
      case 'planner-anthropic':
        await planTasks('task', PROJECT, runtime);
        break;
      case 'validate':
        await validateApiKey('sk-FAKE-wiring-corpus-0123456789', spec.provider);
        break;
      case 'thinking': {
        thinking = thinkingContext();
        const sub = variant.split('@')[0];
        await handleCommand('thinking', sub === '' ? [] : [sub], thinking.ctx);
        break;
      }
    }
  } catch (error) {
    result = `throw: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
  } finally {
    if (savedBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = savedBase;
    if ((variant === 'xai' || variant === 'xai-forced') && grok) grok.responses = savedGrok;
    undoRegistry();
  }

  if (thinking) {
    const strip = (text: string) => text.replace(STATIC_PARAGRAPH, '<static paragraph>');
    return { n: thinking.notices.map(strip), m: thinking.messages.map(strip), x: result };
  }
  const timers = [...new Set(state.timers)].sort((a, b) => a - b);
  return { r: state.requests, t: timers, x: result };
}

// ---------------------------------------------------------------- the matrix (record mode only)

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = join(here, '..', '..', 'config', 'legacyTemplates');

export function templateConfig(id: string): ProviderConfig | null {
  const path = join(TEMPLATE_DIR, `${id}.json`);
  if (!existsSync(path)) return null;
  const parsed = parse(readFileSync(path, 'utf8'), { client: 'cli' });
  return parsed.providers[0]?.config ?? null;
}

export function templateIds(): string[] {
  return readdirSync(TEMPLATE_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

const SAMPLE_CAP = 30;

/** Own ids of a provider: its list (visible first, two retired), and a sample for each pattern of each family; then an unknown id and degenerate text. */
export function modelsFor(cfg: ProviderConfig): string[] {
  const ids: string[] = [];
  const add = (id: string) => { if (!ids.includes(id)) ids.push(id); };
  for (const m of cfg.models.list) if (!isHiddenEntry(m)) add(m.id);
  cfg.models.list.filter((m) => typeof m.replacedBy === 'string').slice(0, 2).forEach((m) => add(m.id));
  for (const fam of cfg.families) {
    for (const pattern of familyPatterns(fam).slice(0, 3)) add(pattern.replace(/\*/g, '-v2'));
  }
  const capped = ids.slice(0, SAMPLE_CAP);
  for (const id of ['zzz-no-such-model', '', 'constructor']) if (!capped.includes(id)) capped.push(id);
  return capped;
}

/** Models that stand for a behaviour: one with a floor, one that rejects sampling, one with a reasoning control, one plain. */
function representatives(cfg: ProviderConfig, models: string[]): string[] {
  const found = new Set<string>();
  const real = models.filter((m) => m !== '' && m !== 'constructor');
  const probes: Array<(r: ReturnType<typeof resolveModel>) => boolean> = [
    (r) => r.outputFloor !== undefined,
    (r) => !r.supports.temperature,
    (r) => (r.reasoning?.tiers.length ?? 0) > 0,
    (r) => r.outputFloor === undefined && r.supports.temperature && (r.reasoning?.tiers.length ?? 0) === 0,
  ];
  for (const probe of probes) {
    const hit = real.find((m) => probe(resolveModel(cfg, m)));
    if (hit !== undefined) found.add(hit);
  }
  // Every model with a cap of its own (SCHEMA 21 #2): they are few, and each one is a case of its own.
  for (const m of real) if (resolveModel(cfg, m).maxOutputTokens !== undefined) found.add(m);
  return [...found];
}

const COMBOS: Array<[number, number]> = [[256, DEFAULT_TEMPERATURE], [DEFAULT_MAX_TOKENS, 1.5], [200000, DEFAULT_TEMPERATURE], [600000, 1.5]];

export function enumerateCases(): CaseSpec[] {
  const out: CaseSpec[] = [];
  const base = (path: PathId, provider: string, model: string, tier: TierName, tools: 0 | 1 = 0, variant = '', maxTokens = DEFAULT_MAX_TOKENS, temperature = DEFAULT_TEMPERATURE) =>
    out.push({ path, provider, model, tier, tools, maxTokens, temperature, variant });

  for (const id of templateIds()) {
    const cfg = templateConfig(id);
    if (!cfg) continue;
    const protocols = new Set(cfg.protocols.map((p) => p.protocol));
    const hasOpenAI = protocols.has('openai-chat') || protocols.has('openai-responses');
    const hasAnthropic = protocols.has('anthropic');
    const models = modelsFor(cfg);
    const reps = representatives(cfg, models);

    // A protocol the provider lacks: one case that ends in the refusal, whatever the model.
    for (const [has, open] of [[hasOpenAI, 'openai'], [hasAnthropic, 'anthropic']] as const) {
      if (has) continue;
      base(`chat-${open}` as PathId, id, models[0], 'auto');
      base(`agent-${open}` as PathId, id, models[0], 'auto', 1);
      base(`planner-${open}` as PathId, id, models[0], 'auto');
    }

    models.forEach((model, index) => {
      for (const tier of TIER_NAMES) {
        if (hasOpenAI) {
          base('chat-openai', id, model, tier);
          for (const tools of [1, 0] as const) base('agent-openai', id, model, tier, tools);
        }
        if (hasAnthropic) {
          base('chat-anthropic', id, model, tier);
          for (const tools of [1, 0] as const) base('agent-anthropic', id, model, tier, tools);
        }
        if (index < 6 && (tier === 'auto' || tier === 'low' || tier === 'max')) {
          if (hasOpenAI) base('fallback-openai', id, model, tier);
          if (hasAnthropic) base('fallback-anthropic', id, model, tier);
        }
      }
      if (hasOpenAI) base('planner-openai', id, model, 'auto');
      if (hasAnthropic) base('planner-anthropic', id, model, 'auto');
      if (index < 8) {
        for (const proto of [hasOpenAI ? 'openai' : null, hasAnthropic ? 'anthropic' : null]) {
          if (proto === null) continue;
          for (const stored of ['auto', 'medium', 'max'] as const) base('thinking', id, model, stored, 0, `@${proto}`);
          for (const sub of ['low', 'medium', 'high', 'max', 'bogus']) base('thinking', id, model, 'auto', 0, `${sub}@${proto}`);
        }
      }
    });

    // max_tokens x temperature, on the models that stand for a behaviour.
    for (const model of reps) {
      for (const [maxTokens, temperature] of COMBOS) {
        for (const tier of ['auto', 'max'] as const) {
          if (hasOpenAI) {
            base('chat-openai', id, model, tier, 0, '', maxTokens, temperature);
            base('agent-openai', id, model, tier, 1, '', maxTokens, temperature);
          }
          if (hasAnthropic) {
            base('chat-anthropic', id, model, tier, 0, '', maxTokens, temperature);
            base('agent-anthropic', id, model, tier, 1, '', maxTokens, temperature);
          }
        }
        if (hasOpenAI) base('fallback-openai', id, model, 'max', 0, '', maxTokens, temperature);
        if (hasAnthropic) base('fallback-anthropic', id, model, 'max', 0, '', maxTokens, temperature);
      }
    }

    // One streamed and one rejected-with-tools agent request per provider; streamed plain chat as well.
    for (const model of models.slice(0, 2)) {
      if (hasOpenAI) { base('agent-openai', id, model, 'auto', 1, 'stream'); base('chat-openai', id, model, 'max', 0, 'stream'); }
      if (hasAnthropic) { base('agent-anthropic', id, model, 'auto', 1, 'stream'); base('chat-anthropic', id, model, 'max', 0, 'stream'); }
    }
    for (const tier of ['auto', 'max'] as const) {
      if (hasOpenAI) base('agent-openai', id, models[0], tier, 1, 'err400-tools');
      if (hasAnthropic) base('agent-anthropic', id, models[0], tier, 1, 'err400-tools');
    }
    base('validate', id, '', 'auto');

    if (id === 'openai') {
      // The three settings of the wire switch and a proxy, on the catalogue models and on ids the catalogue does not list.
      for (const model of models.slice(0, 10)) {
        for (const variant of ['wire:chat', 'wire:responses', 'proxy']) {
          for (const tier of ['auto', 'max'] as const) for (const tools of [1, 0] as const) base('agent-openai', id, model, tier, tools, variant);
        }
      }
      for (const [maxTokens, temperature] of COMBOS) for (const model of reps) base('agent-openai', id, model, 'max', 1, 'wire:responses', maxTokens, temperature);
    }
    if (id === 'ollama') {
      // Ollama's own API (opt-in setting): chat() and agent turns send the temperature and the context window there.
      for (const model of models) {
        for (const temperature of [DEFAULT_TEMPERATURE, 1.5]) {
          base('chat-openai', id, model, 'auto', 0, 'native', DEFAULT_MAX_TOKENS, temperature);
          base('agent-openai', id, model, 'auto', 1, 'native', DEFAULT_MAX_TOKENS, temperature);
        }
      }
    }
    if (id === 'grok') {
      // No provider declares the xAI Responses dialect at HEAD; the case switches it on for the run.
      for (const model of models.slice(0, 10)) {
        for (const tier of ['auto', 'max'] as const) for (const tools of [1, 0] as const) base('agent-openai', id, model, tier, tools, 'xai');
      }
      for (const [maxTokens, temperature] of COMBOS) for (const model of reps) base('agent-openai', id, model, 'max', 1, 'xai', maxTokens, temperature);
    }
  }

  // A provider id nobody declared.
  for (const path of ['chat-openai', 'chat-anthropic', 'agent-openai', 'agent-anthropic', 'fallback-openai', 'fallback-anthropic', 'planner-openai', 'planner-anthropic', 'validate'] as const) {
    for (const model of ['gpt-5.5', 'claude-opus-5-5']) base(path, UNKNOWN_PROVIDER, model, 'max', path.startsWith('agent') ? 1 : 0);
  }
  for (const proto of ['openai', 'anthropic']) base('thinking', UNKNOWN_PROVIDER, 'claude-opus-5-5', 'max', 0, `@${proto}`);
  return out;
}

// ---------------------------------------------------------------- comparison helpers

/** Every leaf of a shape as `path -> text`, so a difference can be named field by field. */
export function flatten(value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (Array.isArray(value)) {
    if (value.length === 0) out[prefix] = '[]';
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) out[prefix] = '{}';
    for (const k of keys) flatten((value as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = JSON.stringify(value);
  }
  return out;
}

export interface FieldDifference {
  key: string;
  spec: CaseSpec;
  field: string;
  old: string;
  new: string;
  /** The whole recorded and live shapes of the case, headers as `lower-case name -> value` (step 3.3e: lets an allowance state what the WHOLE case must become). Absent in synthetic differences. */
  oldShape?: unknown;
  newShape?: unknown;
}

/**
 * A shape with each request's header LIST (`[name, value]` pairs, sorted) turned into a map by lower-case name. A list is compared by index, so
 * one header added or removed shifts every header after it and every field difference says "something else changed"; a map says which header
 * it was. Step 3.3e: the headers are what moved.
 */
export function withHeaderMaps(shape: Shape): unknown {
  if (!Array.isArray(shape.r)) return shape;
  return {
    ...shape,
    r: shape.r.map((request) => {
      const headers: Record<string, string> = {};
      for (const [name, value] of request.headers) headers[name.toLowerCase()] = value;
      return { ...request, headers };
    }),
  };
}

/** The fields in which two shapes differ (both lists sorted). */
export function differences(key: string, oldShape: Shape, newShape: Shape): FieldDifference[] {
  const spec = specOf(key);
  const oldMaps = withHeaderMaps(oldShape);
  const newMaps = withHeaderMaps(newShape);
  const a = flatten(oldMaps);
  const b = flatten(newMaps);
  const out: FieldDifference[] = [];
  for (const field of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (a[field] !== b[field]) out.push({ key, spec, field, old: a[field] ?? '<absent>', new: b[field] ?? '<absent>', oldShape: oldMaps, newShape: newMaps });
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

/** A shape as text with sorted keys: what corpus.json stores and what the test compares. */
export function canonicalJson(shape: Shape): string {
  return JSON.stringify(sortKeys(shape));
}
