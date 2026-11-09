/**
 * The one place where the keys corpus (keys.ts, step 3.4 V0) calls the key functions of the callers. The corpus was recorded from the code at
 * HEAD 4a6c153 (before any caller moved), where these functions take a provider id alone (that version: step34/evidence/keysFacade.pre.ts, copied over
 * this file by the recorder). Since step 3.4 they take the ORIGIN too, and this file asks the production helper for it (`keyOriginOf`, config/index.ts:
 * the origin the provider sends to today): it does not work the origin out itself, so a mistake in that helper is seen by the corpus. The corpus records
 * WHAT THE CALLERS RETURN, never how they are called.
 */
import { clearApiKey, envApiKey, getApiKey, getConfiguredProviders, isConfigured, isConfiguredAsync, keyOriginOf, loadAllApiKeys, loadApiKey, loadStoredApiKey, setApiKey } from '../../config/index';
import { snapshotRequestTarget } from '../../api/requestTarget';

export const facade = {
  loadAll: (): Promise<void> => loadAllApiKeys(),
  loadOne: (id: string): Promise<string> => loadApiKey(id, keyOriginOf(id)),
  stored: (id: string): Promise<string> => loadStoredApiKey(id, keyOriginOf(id)),
  env: (id: string): string => envApiKey(id, keyOriginOf(id)),
  get: (id: string): string => getApiKey(id, keyOriginOf(id)),
  configured: (): string[] => getConfiguredProviders().map((p) => p.id),
  isConfigured: (id: string): boolean => isConfigured(id, keyOriginOf(id)),
  isConfiguredAsync: (id: string): Promise<boolean> => isConfiguredAsync(id, keyOriginOf(id)),
  set: (key: string, id: string): Promise<void> => setApiKey(key, id, keyOriginOf(id)),
  /** Empties the in-memory cache entry of every slot of the provider (and its stores: the corpus empties the stores first). */
  forget: (id: string): Promise<boolean> => clearApiKey(id),
  snapshot: (id: string, stored: 'openai' | 'anthropic', base: string): Record<string, unknown> => {
    const target = snapshotRequestTarget(id, stored, base);
    const auth: Record<string, string> = {};
    for (const [name, value] of Object.entries(target.headers)) {
      const lower = name.toLowerCase();
      if (lower === 'authorization' || lower === 'x-api-key') auth[lower] = value;
    }
    return { key: target.apiKey, auth };
  },
};
