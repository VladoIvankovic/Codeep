/**
 * The matrix of the clone proof (step 3.5a V1, clone.ts): which scenarios are run for every one of the 24 built-in providers and its clone.
 *
 * A scenario is (path, stored protocol, model, key state, network state, wire switch, usage shape, OpenRouter preferences, Ollama native API, history).
 * The matrix is built from the REGISTRY (`providerFor`), not from a list of names written here: the models are the default model, the first visible model and
 * a sample of every family of the provider's own file, plus one model nobody declared; the key variable is the first of the provider's `envKey`.
 *
 * Recipes (each crossed over all 24 providers and both stored protocols; a provider that does not offer the protocol REFUSES the request, and a refusal must
 * be the same for the clone):
 *   base    every model x chat / stream / agent / agent stream / text-tool turn / planner, with a stored key and a good answer
 *   keys    the key from the environment (approved), no key, a key that cannot be sent
 *   net     401, a 400 that names the temperature (one corrected retry), a 400 that rejects tools (the text-tool fallback), 500 (three attempts), no connection
 *   wire    the Responses switch `chat` / `responses` for the agent turn, every model of the providers that have a Responses entry
 *   shapes  the `usage` of the answer (plain, a gap between total and parts, a reported cost, an infinite cost, the Anthropic shapes), JSON and stream
 *   kind    OpenRouter preferences set; Ollama's native transport on, network up and down
 *   history plain chat over a history with `system` messages and one that starts with the assistant
 *   run     a whole `runAgent` run (a good model and a small one: the warning), streamed text included
 *   check   key check (validateApiKey) with every key state
 *
 * What the matrix leaves out on purpose (also in the 3.5a report): the three overrides of `resolveBaseUrl` (a clone does not receive them: tested alone), model
 * lists, the Mac, real keys (invented ones only), the cloud (accountSync has its own tests), the hosted tools of Z.AI and MiniMax (keyed by id; phases 5 and 6),
 * the cost report (utils/tokenTracker.ts prices by id from the old catalogue; D1 forbids touching it, step 3.7 deletes it).
 */
import { familyPatterns, isHiddenEntry } from '../index';
import {
  contextWindowFor, defaultStoredProtocol, isFlatFee, offeredStoredProtocols, outputLimitFor, providerFor, providerInfo, providerKind, replacementFor, resolveFor,
} from '../../config/providerRegistry';
import { agentToolsNoteFor, chatCompletionsCannotCallToolsFor, noStreamWithToolsFor, selectAgentWire, toolsForceReasoningOffFor } from '../../config/providerWire';
import { authModeFor, defaultBaseUrlFor } from '../../config/providerRequest';
import { BASE_SCENARIO, type KeyState, type Path, type Scenario } from './clone';
import { BUILT_IN_IDS } from './cloneSource';

const hasEnvKey = (id: string): boolean => (providerFor(id)?.envKey.length ?? 0) > 0;

/** Models that stand for the behaviours of a provider's file: its default, its first visible model, a sample of every family, and one nobody declared. */
export function modelsFor(id: string, limit = 5): string[] {
  const config = providerFor(id);
  const out: string[] = [];
  const add = (model: string | undefined): void => { if (typeof model === 'string' && model !== '' && !out.includes(model)) out.push(model); };
  if (config) {
    add(config.defaultModel);
    add(config.models.list.find((entry) => !isHiddenEntry(entry))?.id);
    for (const family of config.families) {
      const sample = familyPatterns(family)[0];
      if (sample !== undefined) add(sample.replace(/\*/g, '-v2'));
    }
  }
  const capped = out.slice(0, limit);
  capped.push('zzz-no-such-model');
  return capped;
}

/** The first model of a provider (the one the recipes that do not cross models use). */
export const firstModel = (id: string): string => modelsFor(id)[0] ?? 'zzz-no-such-model';

export const STORED_PROTOCOLS = ['openai', 'anthropic'] as const;

export interface Case { id: string; scenario: Scenario }

const with_ = (s: Partial<Scenario>): Scenario => ({ ...BASE_SCENARIO, ...s });

/** Every scenario of the proof, grouped by recipe. */
export function enumerateRecipes(): Record<string, Case[]> {
  const recipes: Record<string, Case[]> = { base: [], keys: [], net: [], wire: [], shapes: [], kind: [], history: [], run: [], check: [] };
  const push = (recipe: string, id: string, s: Partial<Scenario>): void => { recipes[recipe].push({ id, scenario: with_(s) }); };
  for (const id of BUILT_IN_IDS) {
    const model = firstModel(id);
    for (const stored of STORED_PROTOCOLS) {
      for (const m of modelsFor(id)) {
        for (const path of ['chat', 'chatS', 'agent', 'agentS', 'fallback', 'planner'] as Path[]) push('base', id, { path, stored, model: m });
      }
      for (const key of ['env', 'none', 'unsendable'] as KeyState[]) {
        if (key === 'env' && !hasEnvKey(id)) continue;
        for (const path of ['chat', 'agent', 'fallback', 'planner'] as Path[]) push('keys', id, { path, stored, model, key });
      }
      for (const net of ['401', '400-temp', '400-tools', '500', 'down'] as const) {
        for (const path of ['chat', 'chatS', 'agent', 'agentS', 'fallback', 'planner'] as Path[]) push('net', id, { path, stored, model, net });
      }
      const shapes = stored === 'anthropic' ? ['a-plain', 'a-cache', 'a-zero'] : ['plain', 'gap', 'cost-num', 'cost-inf', 'cached-nested'];
      for (const shape of shapes) {
        for (const path of ['chat', 'chatS', 'agent', 'agentS', 'fallback', 'fallbackS'] as Path[]) push('shapes', id, { path, stored, model, shape });
      }
      for (const prefs of [true]) {
        for (const path of ['chat', 'chatS', 'agent', 'agentS', 'fallback'] as Path[]) push('kind', id, { path, stored, model, prefs });
      }
      for (const history of ['system', 'assistant-first'] as const) {
        for (const path of ['chat', 'chatS'] as Path[]) push('history', id, { path, stored, model, history });
      }
      // runAgent retries a request that fails for another reason than a 4xx (5 s, 10 s per iteration): a whole run is made only on a protocol the provider offers
      if (offeredStoredProtocols(id).includes(stored)) for (const m of [model, 'llama3.2:3b']) push('run', id, { path: 'run', stored, model: m });
    }
    for (const net of ['ok', 'down'] as const) {
      for (const path of ['chat', 'chatS', 'agent', 'agentS'] as Path[]) push('kind', id, { path, stored: 'openai', model, native: true, net });
    }
    for (const wire of ['chat', 'responses'] as const) {
      for (const m of modelsFor(id)) for (const path of ['agent', 'agentS'] as Path[]) push('wire', id, { path, stored: 'openai', model: m, wire });
    }
    for (const key of ['stored', 'none', 'unsendable'] as KeyState[]) push('check', id, { path: 'validate', stored: 'openai', model, key });
  }
  return recipes;
}

export const FACT_TIERS = ['auto', 'low', 'medium', 'high', 'max'] as const;

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value === undefined ? null : value));

/**
 * What the registry resolves for (provider, model) without a request: the provider and the model as resolved (price, reasoning, limits, supports), the identity
 * view, the output limit of every protocol and tier, the context window, the wire the agent turn would choose under each switch, the notes, the address and
 * the auth mode of both stored protocols. `id` and `name` are left out (they are what a clone changes); everything else must be equal.
 */
export function factsOf(id: string, model: string): Record<string, unknown> {
  const resolution = resolveFor(id, model);
  const provider = plain(resolution.provider) as Record<string, unknown>;
  delete provider.id;
  delete provider.name;
  const info = plain(providerInfo(id)) as Record<string, unknown> | null;
  if (info) { delete info.id; delete info.name; }
  const limits: Record<string, number> = {};
  for (const tier of FACT_TIERS) {
    for (const protocol of ['openai-chat', 'anthropic', 'openai-responses'] as const) limits[`${protocol}.${tier}`] = outputLimitFor(resolution, { requested: 4096, protocol, tier });
  }
  const chatEntry = defaultBaseUrlFor(id, 'openai');
  const wires: Record<string, unknown> = {};
  for (const setting of ['auto', 'chat', 'responses']) {
    for (const [label, base] of [['official', chatEntry], ['foreign', 'https://proxy.example.test/v1']] as const) {
      const selection = selectAgentWire(id, model, { storedProtocol: 'openai', resolvedBaseUrl: base, setting });
      wires[`${setting}.${label}`] = { wire: selection.wire, native: selection.nativeTools, dialect: selection.dialect, entry: selection.entry?.protocol ?? null };
    }
  }
  return plain({
    known: resolution.known, provider, model: resolution.model, info, kind: providerKind(id), flatFee: isFlatFee(id), window: contextWindowFor(id, model),
    replacement: replacementFor(id, model) ?? null, offered: offeredStoredProtocols(id), start: defaultStoredProtocol(id) ?? null, limits, wires,
    noStream: noStreamWithToolsFor(id), forceOff: toolsForceReasoningOffFor(id, model), cannotCall: chatCompletionsCannotCallToolsFor(id, model),
    toolsNote: agentToolsNoteFor(id, model), address: [chatEntry, defaultBaseUrlFor(id, 'anthropic')], auth: [authModeFor(id, 'openai'), authModeFor(id, 'anthropic')],
  }) as Record<string, unknown>;
}
