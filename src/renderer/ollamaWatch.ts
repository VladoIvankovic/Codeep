/**
 * When the TUI looks for a local Ollama and when it watches its health (step 3.3f K5).
 *
 * Both used to be a comparison with the name of the active provider (`config.get('provider') !== 'ollama'`); they ask the KIND of the provider now
 * (SCHEMA 6), so a provider the user defines with `kind: "ollama"` is watched like the built-in one, and one that is merely called `ollama` and is
 * `generic` is not. Kept out of main.ts so the decision can be tested without starting the app: importing main.ts runs it.
 *
 * The health check asks the ACTIVE provider of kind `ollama` the way `/model` does (step 3.5c2 O6, renderer/commands/modelListRequest.ts: the SELECTED entry, its
 * `models.endpoint` or `/api/tags` at its native root, signed, the key loaded once), so it pings the server the provider talks to, at the address in the providers
 * file. While a provider that is NOT of kind ollama is active, the start-up detection (only then
 * does `shouldOfferOllama` say yes) asks the address of the provider `ollama` of the file, and only when the file has one (config/index.ts `ollamaOfferAddress`; "Ollama detected
 * ... Run /provider to switch to Ollama"); in step 3.5c `/provider` reads the providers of the file. The settings `ollamaNativeApi`, `ollamaNumCtx` and `ollamaKeepAlive` stay
 * settings of the client.
 */
import { providerKind } from '../config/providerRegistry';

/** The pause between two health checks of the active Ollama provider. */
export const OLLAMA_HEALTH_INTERVAL_MS = 30_000;

/** At startup: suggest switching to a running Ollama only when the active provider is NOT one. */
export function shouldOfferOllama(activeProviderId: string): boolean {
  return providerKind(activeProviderId) !== 'ollama';
}

/** On every tick of the health check: only while the active provider IS of kind ollama. */
export function shouldCheckOllamaHealth(activeProviderId: string): boolean {
  return providerKind(activeProviderId) === 'ollama';
}
