/**
 * Which (provider, model, protocol) the CLI may keep, when the providers can change under the saved choice (Codeep 4.0, phase 3, step 3.5b1 O6).
 *
 * The saved choice is three settings: the provider, the model and the stored protocol (`openai` or `anthropic`). They stayed coherent while the providers were the 24 built-in
 * ones; once a providers.json can replace them (and `applyProfile` can bring in a pair nobody checked) the provider can be gone, can offer no protocol the CLI can store
 * (`ProviderInfo.unusable`), or can offer the model's provider only another protocol. This file answers, purely from the registry, what the choice should be instead:
 *
 *   - the provider exists and is usable, and offers the saved protocol  -> unchanged;
 *   - it exists and is usable but does not offer that protocol          -> the protocol becomes the one it starts on; the model stays (it may be an id the user typed);
 *   - the provider does not exist, or is unusable                       -> the FIRST usable provider of the source, with ITS default model and ITS starting protocol
 *                                                                          (what `setProvider` would write), so the three settings belong together;
 *   - the provider is in the file but the loader DISABLED it            -> null: the settings are left as they are; the user fixes the file (a typo must not cost the choice)
 *   - the registry has no usable provider at all                        -> null: there is nothing to choose, the settings are left as they are (a known gap: the status line
 *                                                                          then shows the id that is stored).
 *
 * Reads only the registry; writes nothing. config/index.ts `reconcileSelection`, `applyProfile` and `getCurrentProvider` use it.
 */
import { defaultStoredProtocol, firstUsableProviderId, offeredStoredProtocols, providerInfo } from './providerRegistry';
import type { StoredProtocol } from './providerRegistry';
import { disabledInFile } from './providerFile';

export interface CoherentSelection {
  readonly provider: string;
  readonly model: string;
  readonly protocol: StoredProtocol;
  /** The pair was already right: nothing to write. */
  readonly unchanged: boolean;
  /** The provider was replaced (so the model and the protocol are the new provider's own). */
  readonly providerChanged: boolean;
}

export function coherentSelection(provider: unknown, model: unknown, protocol: unknown): CoherentSelection | null {
  const id = typeof provider === 'string' ? provider : '';
  // A provider the file HAS but the loader disabled is not gone: the user fixes the file and it is back. The choice is kept as it is (null = nothing to write) and the request says why
  // it cannot be served (providerFile.ts `unavailableProviderSentence`); replacing it would lose the provider and a model the user typed, for good (step 3.5b1 review E-1).
  if (disabledInFile(id) !== null) return null;
  const info = providerInfo(id);
  const text = typeof model === 'string' ? model : '';
  if (info !== null) {
    const offered = offeredStoredProtocols(id);
    if (offered.includes(protocol as StoredProtocol)) return { provider: id, model: text, protocol: protocol as StoredProtocol, unchanged: true, providerChanged: false };
    const start = defaultStoredProtocol(id);
    if (start !== undefined) return { provider: id, model: text, protocol: start, unchanged: false, providerChanged: false };
    // the provider exists but offers no protocol the CLI can store (`ProviderInfo.unusable`): it cannot be kept, so the first usable one below
  }
  const fallback = firstUsableProviderId();
  if (fallback === undefined) return null;
  const fallbackInfo = providerInfo(fallback);
  const start = defaultStoredProtocol(fallback);
  if (fallbackInfo === null || start === undefined) return null;
  return { provider: fallback, model: fallbackInfo.defaultModel, protocol: start, unchanged: false, providerChanged: true };
}
