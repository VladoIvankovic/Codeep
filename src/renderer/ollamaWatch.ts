/**
 * When the TUI looks for a local Ollama and when it watches its health (step 3.3f K5).
 *
 * Both used to be a comparison with the name of the active provider (`config.get('provider') !== 'ollama'`); they ask the KIND of the provider now
 * (SCHEMA 6), so a provider the user defines with `kind: "ollama"` is watched like the built-in one, and one that is merely called `ollama` and is
 * `generic` is not. Kept out of main.ts so the decision can be tested without starting the app: importing main.ts runs it.
 *
 * The address `fetchOllamaModels()` asks (step 3.5a N5) is the one of the ACTIVE provider's own entry when that provider is of kind `ollama` (config/index.ts
 * `ollamaAddressForActive`, through `resolveBaseUrl`: the built-in `ollama` still answers with the setting `ollamaUrl`, a provider the user defined with the address in its
 * file), so the health check pings the server the provider talks to. MEASURED AND KEPT: while a provider that is NOT of kind ollama is active, the start-up detection (only then
 * does `shouldOfferOllama` say yes) asks the address of the built-in `ollama` provider, which is the setting `ollamaUrl`, as it always did ("Ollama detected ... Run /provider to
 * switch to Ollama"); in step 3.5c `/provider` reads the providers of the file. The settings `ollamaNativeApi`, `ollamaNumCtx` and `ollamaKeepAlive` stay settings of the client
 * (migration: 3.6).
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
