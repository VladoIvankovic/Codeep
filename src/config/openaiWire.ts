/**
 * The user's switch for the OpenAI-protocol wire of an agent turn (Codeep 4.0, phase 3, step 3.3d, H1).
 *
 * This is client logic, not provider data: hidden config key `openaiWireApi`, with the environment variable
 * CODEEP_OPENAI_WIRE_API over it. It lived in src/config/providers.ts (the 3.x catalogue, which dies in step 3.7) and moves here
 * with the SAME logic; the old exports stay in that file byte for byte as the oracle of the tests (D1), and nobody in production
 * imports them any more (the guard says so).
 *
 * What the switch DOES is decided elsewhere: `selectAgentWire` (src/config/providerWire.ts) turns the setting into the
 * `noResponses` (chat) and `force` (responses) inputs of `selectProtocol` (src/providers/protocol.ts). This file only reads it.
 *
 * Pure apart from reading `process.env.CODEEP_OPENAI_WIRE_API`. No configuration store, no file system, no network, so the
 * compiled package can load it in a bare directory.
 */

/** The endpoint an OpenAI-protocol agent turn goes to. */
export type OpenAIWire = 'chat' | 'responses';

/**
 * The user-facing switch (hidden config key `openaiWireApi`, env CODEEP_OPENAI_WIRE_API over it):
 *   'auto'      - Responses for a model the provider's file lists as `supports.responses`, at the provider's own address;
 *                 everything else on Chat Completions.
 *   'chat'      - Chat Completions everywhere (the kill switch).
 *   'responses' - also force Responses for model ids the provider's file does not list, and at a proxy only where the openai-responses
 *                 entry names the SAME address as openai-chat (providerWire.ts). The migration of 3.6a moves only openai-chat, so a
 *                 migrated OPENAI_BASE_URL proxy stays on Chat Completions (Q-C of 3.6a); until 3.6a the switch forced Responses
 *                 through an OPENAI_BASE_URL override.
 */
export type OpenAIWireSetting = 'auto' | 'chat' | 'responses';

const OPENAI_WIRE_SETTINGS: readonly OpenAIWireSetting[] = ['auto', 'chat', 'responses'];

/**
 * What an unset switch means: 'auto', since the owner's live verification run of 2026-09-26 (scripts/record-responses-fixture.mjs,
 * recordings in utils/__fixtures__/responses/recorded). The config key is deliberately absent from Conf's defaults (Conf writes
 * defaults to disk), so this reaches every existing install that never set the key.
 */
export const DEFAULT_OPENAI_WIRE_API: OpenAIWireSetting = 'auto';

/**
 * The effective switch: CODEEP_OPENAI_WIRE_API, then the config value, then DEFAULT_OPENAI_WIRE_API. An unrecognised value at
 * either level is ignored rather than trusted, so a typo can never route traffic somewhere new.
 */
export function openAIWireSetting(configValue?: unknown): OpenAIWireSetting {
  const env = (process.env.CODEEP_OPENAI_WIRE_API ?? '').trim().toLowerCase();
  if ((OPENAI_WIRE_SETTINGS as readonly string[]).includes(env)) return env as OpenAIWireSetting;
  const cfg = typeof configValue === 'string' ? configValue.trim().toLowerCase() : '';
  if ((OPENAI_WIRE_SETTINGS as readonly string[]).includes(cfg)) return cfg as OpenAIWireSetting;
  return DEFAULT_OPENAI_WIRE_API;
}
