/**
 * The one place where the wire corpus (wire.ts, step 3.3d W0) reaches the functions that decide WHICH protocol a request
 * uses, whether native tools go out, whether a tools request may stream, which notes the user gets and which protocols a
 * provider offers.
 *
 * The corpus is recorded from the code at HEAD 3bb0f01 (before any caller moved) and compared with the code as it is now.
 * The two trees differ in exactly these imports, so this file exists twice: the PRE version
 * (snapshots/v4/phase3/step33d/evidence/wireFacade.pre.ts) is copied over this one by the recorder; the version in the
 * repository (this one) names the modules the callers use today. Everything else the corpus runs is a real caller (`agentChat`,
 * `agentOpenAIWire`, `/thinking`, `/protocol`, `setProvider`, `resolveDelegateModel`, `resolvePersonalityRuntimeModel`,
 * `validateApiKey`), so a caller that goes back to an old function shows up there; the facade covers the functions that have
 * no exported caller (`fn` cells) and the two inline decisions of agent.ts (`agentRun`, which IS the code runAgent calls).
 */
import {
  agentToolsNoteFor,
  agentTurnReasoningNoteFor,
  chatCompletionsCannotCallToolsFor,
  noStreamWithToolsFor,
  selectAgentWire,
  toolsForceReasoningOffFor,
} from '../../config/providerWire';
import { openAIWireSetting } from '../../config/openaiWire';
import type { OpenAIWire } from '../../config/openaiWire';
import { defaultStoredProtocol, offeredStoredProtocols } from '../../config/providerRegistry';
import { agentRunToolsDecision } from '../../utils/agent';

type Stored = 'openai' | 'anthropic';
const select = (provider: string, model: string, stored: unknown, base: string | null | undefined, setting: unknown) =>
  selectAgentWire(provider, model, { storedProtocol: stored, resolvedBaseUrl: base, setting });

export const facade = {
  wire: (provider: string, model: string, stored: unknown, base: string | null | undefined, setting: unknown): string =>
    select(provider, model, stored, base, setting).wire,
  native: (provider: string, model: string, stored: unknown, base: string | null | undefined, setting: unknown): boolean =>
    select(provider, model, stored, base, setting).nativeTools,
  dialect: (provider: string, model: string, stored: unknown, base: string | null | undefined, setting: unknown): string =>
    select(provider, model, stored, base, setting).dialect,
  noStream: (provider: string): boolean => noStreamWithToolsFor(provider),
  forceOff: (provider: string, model: string, wire: unknown): boolean => toolsForceReasoningOffFor(provider, model, wire as OpenAIWire),
  cannotCall: (provider: string, model: string, wire: unknown): boolean => chatCompletionsCannotCallToolsFor(provider, model, wire as OpenAIWire),
  reasoningNote: (provider: string, model: string, wire: unknown): string | null => agentTurnReasoningNoteFor(provider, model, wire as OpenAIWire),
  toolsNote: (provider: string, model: string, wire: unknown): string | null => agentToolsNoteFor(provider, model, wire as OpenAIWire),
  /** The protocols the CLI offers for the provider, in the 3.x names, SORTED (see wireFacade.pre.ts for why). */
  offered: (provider: string): string[] => [...offeredStoredProtocols(provider)].sort(),
  defaultProtocol: (provider: string): string | undefined => defaultStoredProtocol(provider),
  /** CODEEP_OPENAI_WIRE_API, then the config value, then the default. */
  settingOf: (configValue: unknown): string => openAIWireSetting(configValue),
  /** The two inline decisions of runAgent (agent.ts): whether the system prompt is the native-tools one, and the one-time tools notice. */
  agentRun: (provider: string, model: string, stored: unknown): { useNative: boolean; notice: string | null } => {
    const decision = agentRunToolsDecision(provider, model, stored as Stored);
    return { useNative: decision.useNativeTools, notice: decision.notice };
  },
};
