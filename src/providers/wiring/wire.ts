/**
 * The wire corpus of step 3.3d (W0): what the CLI DECIDES about WHICH protocol a request uses (chat, Responses, anthropic),
 * whether native tools go out, whether a tools request may stream, which notes the user gets, which protocols a provider
 * offers and which one it starts on.
 *
 * A case is (kind, provider, model, class, scenario). Running it drives the REAL callers (`agentChat`, `agentOpenAIWire`,
 * `/thinking`, `/protocol`, `setProvider`, `resolveDelegateModel`, `resolvePersonalityRuntimeModel`, `validateApiKey`) against
 * a config store that lives in a private map, a fake network and invented keys, and the functions that have no exported
 * caller through the facade (wireFacade.ts), and records the answers as a flat map of CELLS. wire.json holds the cells
 * recorded from the 3.14.0 code (HEAD 3bb0f01); wire.test.ts compares the live cells.
 *
 * Kinds:
 *   fn         the pure decisions for (provider, model, stored protocol), over resolved addresses x settings (facade)
 *   proto      the protocols a provider offers and the one it starts on (facade)
 *   setting    openAIWireSetting over env x config values (facade)
 *   agentwire  agentOpenAIWire (config/index.ts) and the two inline decisions of runAgent (agent.ts), over env, config, address
 *   thinking   /thinking <tier> and /thinking status: the wire and the agent-turn note in the text
 *   agentchat  agentChat() with a fake network: which URL, with tools or in text format, streamed or not
 *   protocol   /protocol: the items it offered (3.14.0); since step 3.5c1 a removed command, whose sentence the case waits for
 *   set        setProvider: the stored protocol and the return value
 *   delegate   resolveDelegateModel, persona resolvePersonalityRuntimeModel: the protocol of the runtime
 *   validate   validateApiKey: the protocol of its one request
 *
 * What the matrix leaves out on purpose (also in the 3.3d report): the full product on every provider (the cheap `fn` cells
 * cross everything for `openai`; the others get a short address and setting set), `agentchat` for the `anthropic` stored protocol
 * beyond the providers that offer it, any Mac behaviour, the network (all fake), keys (3.4), the addresses themselves (3.3e).
 *
 * The config spy is as strict as Conf is (set(key, undefined) and a function value THROW). Every write is a cell.
 */
import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { handleCommand, type AppCommandContext } from '../../renderer/commands';
import { agentOpenAIWire, config, setProvider } from '../../config/index';
import { isPersonalityModelPreferenceValid, resolvePersonalityRuntimeModel } from '../../utils/personalities';
import type { Personality } from '../../utils/personalities';
import { resolveDelegateModel } from '../../utils/agent';
import { validateApiKey } from '../../api/index';
import { agentChat } from '../../utils/agentChat';
import { legacyCatalogueForGolden } from '../../config/providers';
import { FAKE_KEY, fakeFetch, resetState, state as netState } from './corpusMocks';
import { leaveCell, migrateCell } from './migratedRoute';
import { keyState, rateState } from './identityState';
import { facade } from './wireFacade';
export { keyState, rateState };

export type Kind = 'fn' | 'proto' | 'setting' | 'agentwire' | 'thinking' | 'agentchat' | 'protocol' | 'set' | 'delegate' | 'persona' | 'validate';

export interface WSpec {
  kind: Kind;
  provider: string;
  model: string;
  /** Informational class of the pair; allowances do not trust it. */
  cls: string;
  scenario: string;
}

export const keyOf = (s: WSpec): string => JSON.stringify([s.kind, s.provider, s.model, s.cls, s.scenario]);
export function specOf(key: string): WSpec {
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
  spec: WSpec;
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
const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

/** Conf's own refusals: an undefined or non-JSON value is an error, not a write. */
function assertWritable(key: string, value: unknown): void {
  if (value === undefined) throw new TypeError('Use `delete()` to clear values');
  const type = typeof value;
  if (type === 'symbol' || type === 'function') throw new TypeError(`Setting a value of type \`${type}\` for key \`${key}\` is not allowed as it's not supported by JSON`);
}

/** The env variables that change a case; cleared for the run so a developer's shell cannot change a case. */
const ENV_NAMES = ['CODEEP_OPENAI_WIRE_API', 'OPENAI_BASE_URL', 'CODEEP_NO_KEY_SYNC', 'CI'];

export const CAT = legacyCatalogueForGolden();
export const PROVIDER_IDS: readonly string[] = Object.keys(CAT.providers);
export const PROBE_PROVIDERS: readonly string[] = [
  'no-such-provider', '', ' ', 'Z.AI', 'z.ai ', 'Z.AI-API', 'anthropic ', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf',
];
export const PROTOTYPE_PROVIDERS: readonly string[] = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
const ALL_PROVIDERS: readonly string[] = [...PROVIDER_IDS, ...PROBE_PROVIDERS];
const clsOf = (id: string): string => (PROVIDER_IDS.includes(id) ? 'catalogue' : PROTOTYPE_PROVIDERS.includes(id) ? 'prototype' : 'unknown');

export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? store[key] : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => {
    assertWritable(key, value);
    writes.push([key, norm(value) as unknown]);
    store[key] = value;
  }) as never);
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
  Object.assign(store, { language: 'en', maxTokens: 4096, temperature: 0.7, reasoningEffort: 'auto', customBaseUrl: 'https://custom.example.test/v1', ollamaUrl: 'http://ollama.example.test:11434', ...values });
  writes.length = 0;
  keyState.on = false; // an invented key for everybody except Ollama, which has none
  keyState.map = {};
  rateState.calls = 0;
  resetState();
  for (const name of ENV_NAMES) delete process.env[name];
  for (const [name, value] of Object.entries(env)) process.env[name] = value;
  migrateCell(); // step 3.6a O11: a cell with a 3.x address override runs as a migrated user runs (migratedRoute.ts); what the migration wrote is not a write of the case
  writes.length = 0;
}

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

// ---------------------------------------------------------------- the axes

const IDENTITY_KEYS = new Set(['provider', 'model', 'protocol', 'configuredProviderIds', 'syncKeysToCloud']);
const writesCell = (): unknown => writes.filter(([k]) => IDENTITY_KEYS.has(k)).map(([k, v]) => [k, v]);

/** The stored protocol values: the two 3.x names, nothing, a ProtocolId in the stored slot, a member of Object.prototype, plain garbage. */
export const STORED: Readonly<Record<string, unknown>> = {
  openai: 'openai',
  anthropic: 'anthropic',
  undefined: undefined,
  'openai-chat': 'openai-chat',
  responses: 'responses',
  constructor: 'constructor',
  garbage: 'garbage',
};
const STORED_ALL = Object.keys(STORED);
const STORED_TWO = ['openai', 'anthropic'];

/** The resolved address of the OpenAI chain, as the callers hand it over. */
function officialOf(provider: string): string {
  return hasOwn(CAT.providers, provider) ? CAT.providers[provider].protocols.openai?.baseUrl ?? 'https://no-openai-entry.example.test/v1' : 'https://no-openai-entry.example.test/v1';
}
const FOREIGN = 'https://proxy.example.test/v1';
export function baseOf(label: string, provider: string): string | null | undefined {
  const o = officialOf(provider);
  switch (label) {
    case 'official': return o;
    case 'official/': return `${o}/`;
    case 'official//': return `${o}//`;
    case 'official-padded': return `  ${o} `;
    case 'official-caps': return o.toUpperCase();
    case 'sameorigin-path': return `${new URL(o).origin}/v9`;
    case 'foreign': return FOREIGN;
    case 'empty': return '';
    case 'null': return null;
    case 'undefined': return undefined;
    default: throw new Error(`unknown base label ${label}`);
  }
}
const BASES_ALL = ['official', 'official/', 'official//', 'official-padded', 'official-caps', 'sameorigin-path', 'foreign', 'empty', 'null', 'undefined'];
const BASES_SHORT = ['official', 'official/', 'foreign'];

const SETTINGS: Readonly<Record<string, unknown>> = { auto: 'auto', chat: 'chat', responses: 'responses', undefined: undefined, garbage: 'garbage' };
const SETTINGS_ALL = Object.keys(SETTINGS);
const SETTINGS_SHORT = ['auto', 'chat', 'responses'];

/** The visible models of a catalogue provider, in the order of the old catalogue. */
export const VISIBLE = (providerId: string): string[] => (hasOwn(CAT.providers, providerId) ? CAT.providers[providerId].models.map((m) => m.id) : []);

/** Every model the `openai` cases use: the catalogue (visible and retired), snapshots, other spellings, models it never listed, and degenerate strings. */
export const OPENAI_MODELS: readonly string[] = [
  ...VISIBLE('openai'),
  'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini',
  'gpt-6-sol-2026-09-01', 'gpt-6-luna-2026-09-01', 'gpt-6-astra-2026-09-01', 'gpt-6.1-sol-2026-09-01', 'gpt-5.5-2026-04-23', 'gpt-5.6-sol-2026-10-01',
  'GPT-6-SOL', 'GPT-6-ASTRA', 'gpt-6-1-sol', 'openai/gpt-6-sol', 'openai/gpt-6.1-sol',
  'gpt-4.1', 'gpt-4o', 'gpt-6', 'gpt-6-solar', 'zzz-no-such-model', '', ' ', 'constructor', '__proto__',
];
const OPENROUTER_EXTRA = ['openai/gpt-6-sol', 'openai/gpt-6.1-sol', 'openai/gpt-6-astra', 'openai/gpt-6-luna', 'openai/gpt-5.6-sol', 'anthropic/claude-opus-5'];

/** The models a provider's cases use (besides `openai`, which has OPENAI_MODELS). */
export function modelsOf(provider: string): string[] {
  const own = VISIBLE(provider);
  const picks = [own[0], own[own.length - 1]].filter((m): m is string => typeof m === 'string');
  const out = [...new Set([...picks, 'zzz-no-such-model'])];
  if (provider === 'openrouter') out.push(...OPENROUTER_EXTRA);
  if (provider === 'qwen') out.push('qwen3.8-max');
  if (provider === 'minimax' || provider === 'minimax-cn') out.push('MiniMax-M3.1-Flash');
  if (!hasOwn(CAT.providers, provider)) out.push('gpt-6-sol', 'gpt-6-astra');
  return [...new Set(out)];
}

// ---------------------------------------------------------------- running a case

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

// the scenario texts of the real-caller kinds: `stored|setting|env|base`
interface Situation {
  stored: string;
  setting: string;
  /** CODEEP_OPENAI_WIRE_API: 'unset' or a value. */
  env: string;
  /** OPENAI_BASE_URL: a base label or 'unset'. */
  oaiBase: string;
}
const situationText = (s: Situation): string => `${s.stored}|${s.setting}|${s.env}|${s.oaiBase}`;
function situationOf(text: string): Situation {
  const [stored, setting, env, oaiBase] = text.split('|');
  return { stored, setting, env, oaiBase };
}
function applySituation(provider: string, s: Situation): { values: Record<string, unknown>; env: Record<string, string> } {
  const values: Record<string, unknown> = {};
  if (s.setting !== 'absent') values.openaiWireApi = SETTINGS[s.setting];
  const env: Record<string, string> = {};
  if (s.env !== 'unset') env.CODEEP_OPENAI_WIRE_API = s.env === 'padded-responses' ? '  RESPONSES ' : s.env;
  if (s.oaiBase !== 'unset') env.OPENAI_BASE_URL = String(baseOf(s.oaiBase, 'openai'));
  void provider;
  return { values, env };
}

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];

/** A request the fake network saw, reduced to what the wire decision shows. */
function requestCell(r: { url: string; body: unknown; headers: [string, string][] }, base: string | null | undefined): Record<string, unknown> {
  const body = (r.body !== null && typeof r.body === 'object' ? r.body : {}) as Record<string, unknown>;
  const tools = body.tools;
  return {
    path: typeof base === 'string' && base !== '' && r.url.startsWith(base) ? r.url.slice(base.length) : r.url,
    tools: Array.isArray(tools) ? tools.length : tools === undefined ? 0 : '<odd>',
    stream: body.stream === true,
    keys: Object.keys(body).sort().join(','),
    auth: r.headers.map(([n]) => n.toLowerCase()).filter((n) => n === 'authorization' || n === 'x-api-key').join(','),
  };
}

const personality = (providerId: string, model: string): Personality =>
  ({ name: 'bot', displayName: 'Bot', structured: true, modelPreference: `${providerId}/${model}` } as unknown as Personality);

export async function runCase(spec: WSpec): Promise<Cells> {
  const { kind, provider, model, scenario } = spec;
  switch (kind) {
    case 'fn': {
      // scenario: the stored protocol label. Cells over addresses x settings, then the model-level notes
      const stored = STORED[scenario];
      const bases = provider === 'openai' ? BASES_ALL : BASES_SHORT;
      const settings = provider === 'openai' ? SETTINGS_ALL : SETTINGS_SHORT;
      const cells: Cells = {};
      for (const b of bases) {
        for (const s of settings) {
          const base = baseOf(b, provider);
          const setting = SETTINGS[s];
          cells[`${b}.${s}.wire`] = attempt(() => facade.wire(provider, model, stored, base, setting));
          cells[`${b}.${s}.native`] = attempt(() => facade.native(provider, model, stored, base, setting));
          cells[`${b}.${s}.dialect`] = attempt(() => facade.dialect(provider, model, stored, base, setting));
        }
      }
      cells.noStream = attempt(() => facade.noStream(provider));
      for (const w of ['chat', 'responses', 'undefined']) {
        const wire = w === 'undefined' ? undefined : w;
        cells[`forceOff.${w}`] = attempt(() => facade.forceOff(provider, model, wire));
        cells[`cannotCall.${w}`] = attempt(() => facade.cannotCall(provider, model, wire));
        cells[`reasoningNote.${w}`] = attempt(() => facade.reasoningNote(provider, model, wire));
        cells[`toolsNote.${w}`] = attempt(() => facade.toolsNote(provider, model, wire));
      }
      return cells;
    }
    case 'proto':
      return { offered: attempt(() => facade.offered(provider)), default: attempt(() => facade.defaultProtocol(provider)) };
    case 'setting': {
      const cells: Cells = {};
      const envs: Record<string, string | undefined> = { unset: undefined, empty: '', auto: 'auto', chat: 'chat', responses: 'responses', padded: '  RESPONSES ', caps: 'CHAT', junk: 'junk', space: ' ' };
      const values: Record<string, unknown> = { absent: undefined, null: null, number: 5, object: {}, auto: 'auto', chat: 'chat', responses: 'responses', padded: ' Chat ', caps: 'RESPONSES', empty: '', junk: 'junk' };
      for (const [e, ev] of Object.entries(envs)) {
        for (const [v, value] of Object.entries(values)) {
          if (ev === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
          else process.env.CODEEP_OPENAI_WIRE_API = ev;
          cells[`${e}.${v}`] = attempt(() => facade.settingOf(value));
        }
      }
      delete process.env.CODEEP_OPENAI_WIRE_API;
      return cells;
    }
    case 'agentwire': {
      const s = situationOf(scenario);
      const { values, env } = applySituation(provider, s);
      const stored = STORED[s.stored];
      reset({ provider, model, protocol: stored, ...values }, env);
      return {
        wire: attempt(() => agentOpenAIWire(provider, model, stored as 'openai')),
        run: attempt(() => norm(facade.agentRun(provider, model, stored))),
      };
    }
    case 'thinking': {
      // scenario: `sub|situation`; sub is a tier or `status`
      const at = scenario.indexOf('|');
      const sub = scenario.slice(0, at);
      const s = situationOf(scenario.slice(at + 1));
      const { values, env } = applySituation(provider, s);
      reset({ provider, model, protocol: STORED[s.stored], ...values }, env);
      const { ctx, calls } = recordingContext();
      const ended = await attemptAsync(async () => { await handleCommand('thinking', [sub], ctx); return 'ok'; });
      return { ended, calls };
    }
    case 'agentchat': {
      // scenario: `stored|setting|base|stream`
      const [storedLabel, settingLabel, baseLabel, streamLabel] = scenario.split('|');
      const stored = STORED[storedLabel];
      reset({ provider, model, protocol: stored, openaiWireApi: SETTINGS[settingLabel] });
      const base = storedLabel === 'anthropic'
        ? (hasOwn(CAT.providers, provider) ? CAT.providers[provider].protocols.anthropic?.baseUrl : undefined) ?? 'https://anthropic.example.test'
        : baseOf(baseLabel, provider);
      // A hand-made snapshot (3.3e: RequestTarget carries `auth` and the ready headers). The headers are the ones the 3.14.0 callers built from `x-api-key`/`Bearer`.
      const target = Object.freeze({
        providerId: provider, protocol: stored as 'openai', baseUrl: base as string, origin: null as string | null, apiKey: FAKE_KEY, omitted: [] as const,
        auth: storedLabel === 'anthropic' ? 'x-api-key' as const : 'bearer' as const,
        headers: Object.freeze<Record<string, string>>(storedLabel === 'anthropic' ? { 'x-api-key': FAKE_KEY, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${FAKE_KEY}` }),
      });
      const onChunk = streamLabel === 'stream' ? () => {} : undefined;
      const ended = await attemptAsync(async () => { await agentChat(MESSAGES, 'SYS', onChunk, undefined, undefined, undefined, { providerId: provider, model, protocol: stored as 'openai', target }); return 'ok'; });
      return { ended, requests: netState.requests.map((r) => requestCell(r, base)) };
    }
    case 'protocol': {
      reset({ provider, model: 'stored-model', protocol: STORED[scenario] });
      const { ctx, calls } = recordingContext();
      const ended = await attemptAsync(async () => { await handleCommand('protocol', [], ctx); return 'ok'; });
      // Step 3.5c1 (O4, O10; review F01): /protocol is a REMOVED command, and the dispatcher sends a removed name's sentence AFTER handleCommand returned (its `default:`
      // looks for a skill of that name first and does not await it). The matrix is pinned, so the kind stays; it waits for that sentence, at most 2 s, then records.
      for (let waited = 0; calls.length === 0 && waited < 2000; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
      return { ended, calls, writes: writesCell() };
    }
    case 'set': {
      reset({ provider: 'anthropic', model: 'before', protocol: 'anthropic' });
      const ret = attempt(() => setProvider(provider));
      // the key load setProvider starts is fire-and-forget; let it settle before the next case resets anything
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { ret, writes: writesCell(), provider: norm(store.provider), model: norm(store.model), protocol: norm(store.protocol) };
    }
    case 'delegate': {
      // scenario: `cross` or `same|<current protocol label>`
      reset({}, {});
      const [where, protocolLabel] = scenario.split('|');
      const current = where === 'cross'
        ? { providerId: 'openai', model: 'm', protocol: 'openai' as const }
        : { providerId: provider, model: 'm', protocol: STORED[protocolLabel] as 'openai' };
      const ret = await attemptAsync(async () => norm(await resolveDelegateModel(`${provider}/${model}`, current)));
      return { ret };
    }
    case 'persona': {
      const [where, protocolLabel] = scenario.split('|');
      const bot = personality(provider, model);
      const current = where === 'cross'
        ? { providerId: 'openai', model: 'x', protocol: 'openai' as const }
        : { providerId: provider, model: 'x', protocol: STORED[protocolLabel] as 'openai' };
      reset({}, {});
      return {
        valid: attempt(() => isPersonalityModelPreferenceValid(bot)),
        runtime: attempt(() => norm(resolvePersonalityRuntimeModel(bot, current))),
      };
    }
    case 'validate': {
      reset({ provider: 'z.ai', model: 'm', protocol: 'openai' });
      const ret = await attemptAsync(async () => norm(await validateApiKey(FAKE_KEY, provider)));
      return {
        ret,
        requests: netState.requests.map((r) => {
          const body = (r.body !== null && typeof r.body === 'object' ? r.body : {}) as Record<string, unknown>;
          return { url: r.url, method: r.method, auth: r.headers.map(([n]) => n.toLowerCase()).filter((n) => n === 'authorization' || n === 'x-api-key' || n === 'anthropic-version').join(','), keys: Object.keys(body).sort().join(','), model: body.model };
        }),
      };
    }
  }
}

// ---------------------------------------------------------------- the matrix (record mode, allowance list)

export function enumerateCases(): WSpec[] {
  const out: WSpec[] = [];
  const seen = new Set<string>();
  const push = (kind: Kind, provider: string, model: string, cls: string, scenario: string) => {
    const spec = { kind, provider, model, cls, scenario };
    if (!seen.has(keyOf(spec))) { seen.add(keyOf(spec)); out.push(spec); }
  };

  // fn / proto: every provider, a few models, the stored protocols
  for (const id of ALL_PROVIDERS) {
    push('proto', id, '', clsOf(id), '');
    const models = id === 'openai' ? OPENAI_MODELS : modelsOf(id);
    models.forEach((model, i) => {
      const stored = id === 'openai' || i === 0 ? STORED_ALL : STORED_TWO;
      for (const s of stored) push('fn', id, model, clsOf(id), s);
    });
  }
  push('setting', '', '', 'env', '');

  // agentwire: the real agentOpenAIWire and the two inline decisions of runAgent, over config, env and the OpenAI address
  const situations = (stored: string, settings: string[], envs: string[], bases: string[]): Situation[] =>
    settings.flatMap((setting) => envs.flatMap((env) => bases.map((oaiBase) => ({ stored, setting, env, oaiBase }))));
  const wideOpenai = [
    ...situations('openai', SETTINGS_ALL.concat('absent'), ['unset'], ['unset', 'official', 'official/', 'official-padded', 'official-caps', 'sameorigin-path', 'foreign', 'empty']),
    ...situations('openai', ['auto', 'absent'], ['empty', 'chat', 'responses', 'padded-responses', 'junk'], ['unset', 'foreign']),
    ...situations('anthropic', ['auto', 'responses'], ['unset'], ['unset']),
    ...situations('undefined', ['auto', 'responses'], ['unset'], ['unset']),
    ...situations('garbage', ['responses'], ['unset'], ['unset']),
    ...situations('openai-chat', ['responses'], ['unset'], ['unset']),
    ...situations('constructor', ['responses'], ['unset'], ['unset']),
  ];
  const narrow = [
    ...situations('openai', ['auto', 'chat', 'responses'], ['unset'], ['unset', 'foreign']),
    ...situations('anthropic', ['auto'], ['unset'], ['unset']),
    ...situations('garbage', ['auto'], ['unset'], ['unset']),
  ];
  for (const id of ALL_PROVIDERS) {
    const models = id === 'openai' ? OPENAI_MODELS : modelsOf(id).slice(0, 3);
    for (const model of models) for (const s of id === 'openai' ? wideOpenai : narrow) push('agentwire', id, model, clsOf(id), situationText(s));
  }

  // thinking: the text /thinking prints (the wire and the agent-turn note), on the models that have a thinking control
  const thinkingSituations = [
    ...situations('openai', ['auto', 'chat', 'responses'], ['unset'], ['unset', 'foreign']),
    ...situations('openai', ['auto'], ['chat', 'responses'], ['unset']),
    ...situations('anthropic', ['auto'], ['unset'], ['unset']),
  ];
  const thinkingModels = (id: string): string[] => (id === 'openai' ? OPENAI_MODELS.filter((m) => !['', ' ', 'constructor', '__proto__', 'GPT-6-ASTRA'].includes(m)) : modelsOf(id).slice(0, 2));
  for (const id of ['openai', 'anthropic', 'openrouter', 'z.ai', 'minimax', 'custom', 'no-such-provider', 'grok']) {
    for (const model of thinkingModels(id)) {
      for (const s of id === 'openai' ? thinkingSituations : thinkingSituations.filter((t) => t.setting !== 'responses' || t.oaiBase === 'unset').slice(0, 5)) {
        push('thinking', id, model, clsOf(id), `high|${situationText(s)}`);
      }
    }
  }
  for (const model of ['gpt-6-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-5.6-sol']) {
    for (const s of thinkingSituations) push('thinking', 'openai', model, 'catalogue', `status|${situationText(s)}`);
  }

  // agentchat: the request itself
  const chatModels = (id: string): string[] => (id === 'openai'
    ? ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-4.1', 'gpt-6-sol-2026-09-01', 'zzz-no-such-model']
    : id === 'openrouter' ? [...modelsOf(id).slice(0, 1), ...OPENROUTER_EXTRA.slice(0, 3)]
    : modelsOf(id).slice(0, 2));
  for (const id of ALL_PROVIDERS) {
    for (const model of chatModels(id)) {
      const wide = id === 'openai';
      for (const stored of wide ? ['openai', 'anthropic'] : (VISIBLE(id).length > 0 || id === 'no-such-provider') ? ['openai', 'anthropic'] : ['openai']) {
        for (const stream of ['stream', 'plain']) {
          if (stored === 'anthropic') { push('agentchat', id, model, clsOf(id), `${stored}|auto|official|${stream}`); continue; }
          const settings = wide ? ['auto', 'chat', 'responses', 'garbage'] : ['auto', 'chat', 'responses'];
          const bases = wide ? ['official', 'official/', 'official-padded', 'official-caps', 'sameorigin-path', 'foreign', 'empty'] : ['official'];
          for (const setting of settings) for (const base of bases) push('agentchat', id, model, clsOf(id), `${stored}|${setting}|${base}|${stream}`);
        }
      }
    }
  }
  for (const stored of ['undefined', 'garbage', 'constructor', 'openai-chat']) {
    for (const id of ['openai', 'z.ai', 'minimax', 'anthropic']) push('agentchat', id, id === 'openai' ? 'gpt-6-sol' : modelsOf(id)[0], clsOf(id), `${stored}|auto|official|stream`);
  }

  // protocol, set, delegate, persona, validate: every provider
  for (const id of ALL_PROVIDERS) {
    const cls = clsOf(id);
    for (const s of ['openai', 'anthropic', 'undefined']) push('protocol', id, '', cls, s);
    push('set', id, '', cls, '');
    push('validate', id, '', cls, '');
    const own = VISIBLE(id)[0] ?? 'zzz-no-such-model';
    for (const model of [own, 'zzz-no-such-model']) {
      push('delegate', id, model, cls, 'cross');
      push('persona', id, model, cls, 'cross');
      for (const s of id === 'openai' || id === 'anthropic' || id === 'minimax' || id === 'z.ai' ? STORED_ALL : STORED_TWO) {
        push('delegate', id, model, cls, `same|${s}`);
        push('persona', id, model, cls, `same|${s}`);
      }
    }
  }
  return out;
}

/** Hash of the case list, for the "the recorded corpus is the one the matrix describes" check. */
export const matrixDigest = (): string => createHash('sha1').update(enumerateCases().map(keyOf).join('\n')).digest('hex').slice(0, 12);
