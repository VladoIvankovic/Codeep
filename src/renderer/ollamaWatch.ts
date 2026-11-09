/**
 * When the TUI looks for a local Ollama and when it watches its health (step 3.3f K5).
 *
 * Both used to be a comparison with the name of the active provider (`config.get('provider') !== 'ollama'`); they ask the KIND of the provider now
 * (SCHEMA 6), so a provider the user defines with `kind: "ollama"` is watched like the built-in one, and one that is merely called `ollama` and is
 * `generic` is not. Kept out of main.ts so the decision can be tested without starting the app: importing main.ts runs it.
 *
 * The address that `fetchOllamaModels()` asks is still the SETTING `ollamaUrl`, not the address of the provider's entry: a provider of kind `ollama`
 * at another address is therefore pinged at the setting's address. That is a limit for step 3.5 (model-list requests by the entry's `models.endpoint`);
 * the settings `ollamaUrl`, `ollamaNativeApi`, `ollamaNumCtx` and `ollamaKeepAlive` stay settings of the client (migration: 3.6).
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
