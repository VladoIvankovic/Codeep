/**
 * Which protocol a request uses and which tools go out (Codeep 4.0, phase 3, step 3.3d).
 *
 * Until 3.3c the CLI decided this from the 3.x catalogue's functions (`openAIWireApi`, `supportsNativeTools`,
 * `providerNoStreamWithTools`, `chatCompletionsCannotCallTools`, `toolsForceReasoningOff`, `responsesDialectFor` and the two notes).
 * Now the decision is the provider's file (the registry, src/config/providerRegistry.ts) run through `selectProtocol` and
 * `usesNativeTools` of src/providers, and this module is the one place that turns the CLI's own inputs (the stored protocol,
 * the resolved address of the OpenAI chain, the user's switch) into them. The old functions stay in src/config/providers.ts
 * as the oracle of the tests until step 3.7 and nobody in production calls them (src/providers/wiring/guard.ts).
 *
 * Rules (the decisions H1 to H11 of the 3.3d spec):
 *   - The stored protocol is the 3.x name (`openai`, `anthropic`). Anything else is NO protocol. A protocol the provider does not offer
 *     is no entry either: `selectProtocol` would otherwise quietly take ANOTHER entry for a `userChoice` it cannot honour (N-2 of
 *     3.3a), where 3.14.0 sent no native tools, took the chat wire and offered the protocol nowhere (H3).
 *   - The address rule stays the 3.x rule of exact equality (H4): the Responses entries are dropped from the candidates unless the
 *     resolved address of the chain equals the entry's official address (trailing `/` ignored, surrounding blanks of the resolved
 *     one ignored), or the user forces Responses. `selectProtocol` has the weaker same-ORIGIN rule (SCHEMA 5.4); it would send a
 *     request to the official path while the user configured another path of the same host.
 *   - A Responses entry counts only where it names the SAME address as the chat entry (trailing `/` ignored; review C-1 of 3.5a): the request is addressed by the
 *     chain (`<address>/responses`) and signed by the entry (N1), so an entry at another path of the same host would be signed by one and sent to the other.
 *   - The user's switch (`openaiWireApi`) is `noResponses` for `chat` and `force` for `responses` (H5); `auto` and anything else is neither.
 *   - Native tools are decided on the entry that is USED, after the Responses upgrade (H6).
 *   - Everything about an unknown provider, or a name from Object.prototype, is the answer for an unknown provider (H10).
 *
 * Pure: no configuration store, no environment, no network. The caller passes in the setting and the address. The import graph is
 * src/providers, the registry and openaiWire.ts, so the compiled package can load it in a bare directory.
 */
// '../providers/index' and not '../providers': see providerRegistry.ts
import { implementedProtocols, selectProtocol, usesNativeTools } from '../providers/index';
import type { ProtocolEntry } from '../providers/index';
import { providerFor, resolveFor, storedProtocolId } from './providerRegistry';
import type { Resolution } from './providerRegistry';
import type { OpenAIWire } from './openaiWire';

/** What the caller knows about the request the wire is chosen for. */
export interface WireInput {
  /** The stored protocol (config `protocol`, a runtime's protocol): `openai` or `anthropic`; anything else selects nothing. */
  storedProtocol?: unknown;
  /** The resolved address of the OpenAI chain (`OPENAI_BASE_URL`, `customBaseUrl`, `ollamaUrl`, else the official one). Only the OpenAI chain's Responses upgrade looks at it. */
  resolvedBaseUrl?: string | null;
  /** The user's switch, already read from the environment and the config (`openAIWireSetting`): `auto`, `chat` or `responses`. */
  setting?: unknown;
}

export interface WireSelection {
  /** The provider and the model resolved against it. */
  readonly resolution: Resolution;
  /** The entry the request goes over, after the Responses upgrade; null when the provider offers no entry for the stored protocol (and for an unknown provider). */
  readonly entry: ProtocolEntry | null;
  /** `responses` iff the entry is the Responses one; `chat` otherwise, also when there is no entry. */
  readonly wire: OpenAIWire;
  /** Whether native tool definitions go out for this request (false when there is no entry). */
  readonly nativeTools: boolean;
  /** The Responses dialect of the entry in use; `openai` when the entry is not a Responses one. */
  readonly dialect: 'openai' | 'xai';
}

const trimSlashes = (url: string): string => url.replace(/\/+$/, '');

/**
 * The entry an agent turn (a request that carries tools) for this provider and model goes over, or null. `selectProtocol` with
 * the CLI as client, the translated stored protocol as `userChoice`, and the candidates filtered by the address rule (H4).
 */
function chooseEntry(resolution: Resolution, input: WireInput): ProtocolEntry | null {
  const userChoice = storedProtocolId(input.storedProtocol);
  if (!resolution.known || userChoice === null) return null;
  const offered = implementedProtocols(resolution.provider.protocols, 'cli');
  // H3: a stored protocol the provider does not offer is not a choice at all
  if (!offered.some((entry) => entry.protocol === userChoice)) return null;
  const force = input.setting === 'responses';
  const chat = offered.find((entry) => entry.protocol === 'openai-chat');
  const official = chat ? trimSlashes(chat.baseUrl) : '';
  // C-1 (review of 3.5a): the request goes to <the address of the chain>/responses, never to the Responses entry's own address, and it is SIGNED by that entry (N1).
  // An entry that names another address than the chat entry would be signed by one entry and sent to the path of the other, so it counts only where it names the
  // same address as the chat entry (trailing slashes ignored); another path of the same origin is not an upgrade. All 24 built-in templates name the same address.
  let candidates = offered.filter((entry) => entry.protocol !== 'openai-responses' || (official !== '' && trimSlashes(entry.baseUrl) === official));
  if (!force) {
    // H4: Responses only at the official address of the chain; the 3.x rule is exact equality, not the same origin
    const resolved = trimSlashes(typeof input.resolvedBaseUrl === 'string' ? input.resolvedBaseUrl.trim() : '');
    if (official === '' || resolved !== official) candidates = candidates.filter((entry) => entry.protocol !== 'openai-responses');
  }
  return selectProtocol({ protocols: candidates }, resolution.model, 'cli', {
    carriesTools: true,
    userChoice,
    noResponses: input.setting === 'chat',
    force,
  });
}

/**
 * Everything one agent turn needs to know about its wire, decided once from one selection (H2): the entry, the wire, whether native
 * tools go out and the Responses dialect. Never throws. `model` is whatever the caller holds (a non-string is no model).
 */
export function selectAgentWire(providerId: string, modelId: string, input: WireInput = {}): WireSelection {
  const resolution = resolveFor(providerId, modelId);
  const entry = chooseEntry(resolution, input);
  const responses = entry !== null && entry.protocol === 'openai-responses';
  return {
    resolution,
    entry,
    wire: responses ? 'responses' : 'chat',
    // H6 / SCHEMA 21 #5: decided on the entry that is USED (after the Responses upgrade), with the model's `supports.tools` and `toolsOnChat`.
    // GPT-6 Astra and 6.1 Sol on Chat Completions (a proxy, or the switch on `chat`) send no native tools from the first request; 3.14.0 sent
    // them, got a 400 and fell back to the text-tool format. Over Responses they keep their tools: the entry in use is the Responses one.
    nativeTools: entry !== null && usesNativeTools(entry, resolution.model),
    dialect: responses ? ((entry as ProtocolEntry).responsesDialect ?? 'openai') : 'openai',
  };
}

/**
 * Whether the provider's OpenAI-compatible endpoint rejects `tools` together with `stream: true` (Alibaba/Qwen): callers must
 * issue tool-bearing agent turns non-streamed (H7). A property of the PROVIDER (`quirks.noStreamWithTools`), not of the model; false
 * for a provider the source does not know.
 */
export function noStreamWithToolsFor(providerId: string): boolean {
  return providerFor(providerId)?.quirks.noStreamWithTools === true;
}

/**
 * GPT-6 Sol and Luna on Chat Completions support function calling "only with `reasoning_effort` set to `none`", so a request that
 * carries tools to them sends "none" whatever /thinking says. The rule is Chat Completions' only: over Responses (the default for
 * `openai` at its official address) it never applies. Decided by the resolved model's `reasoning.offWithTools` (H8); `wire` defaults
 * to `chat` as before.
 */
export function toolsForceReasoningOffFor(providerId: string, model: string, wire: OpenAIWire = 'chat'): boolean {
  if (wire !== 'chat') return false;
  return resolveFor(providerId, model).model.reasoning?.offWithTools === true;
}

/**
 * What /thinking must tell the user when the tier does not reach every request for this model, or null. Null on the Responses wire.
 * The text is the 3.14.0 text byte for byte (H8; it names OpenAI and GPT-6 because they are the only ones that set the flag today:
 * generalise it when a file may set `offWithTools` on another provider, step 3.5).
 */
export function agentTurnReasoningNoteFor(providerId: string, model: string, wire: OpenAIWire = 'chat'): string | null {
  if (!toolsForceReasoningOffFor(providerId, model, wire)) return null;
  return `Agent turns on ${model} send reasoning_effort "none" whatever the tier — OpenAI's Chat Completions API lets GPT-6 Sol and Luna call tools only with reasoning off. The tier applies to plain chat.`;
}

/**
 * GPT-6 Astra and GPT-6.1 Sol cannot call tools on Chat Completions ("tool calling requires Responses"): the model's
 * `supports.toolsOnChat` is false (H8). `wire` defaults to `chat`; over Responses they can.
 */
export function chatCompletionsCannotCallToolsFor(providerId: string, model: string, wire: OpenAIWire = 'chat'): boolean {
  if (wire !== 'chat') return false;
  return resolveFor(providerId, model).model.supports.toolsOnChat === false;
}

/**
 * The one-time notice runAgent gives when this model's agent turns cannot call tools natively on the wire they go to, or null. It
 * names how to get native tool calls back, since each way out is a setting the user controls. The text is the 3.14.0 text byte for
 * byte (H8).
 */
export function agentToolsNoteFor(providerId: string, model: string, wire: OpenAIWire = 'chat'): string | null {
  if (!chatCompletionsCannotCallToolsFor(providerId, model, wire)) return null;
  return `${model} cannot call tools over Chat Completions, and its agent turns go there (an OPENAI_BASE_URL proxy, or openaiWireApi / CODEEP_OPENAI_WIRE_API set to "chat"), so they use Codeep's text tool format instead. For native tool calls use the official base URL with the switch on auto, set it to "responses" if your proxy serves /v1/responses, or pick GPT-6 Sol (gpt-6-sol), which calls tools there with reasoning off.`;
}
