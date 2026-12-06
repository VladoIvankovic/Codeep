/**
 * The model list of a provider, asked one way (Codeep 4.0, phase 3, step 3.5c2 O6): shared by `/model` (renderer/commands/modelMenu.ts, where it was inline in
 * 3.5c1) and the Ollama health check of main.ts (which asked an unsigned, hard-coded `/api/tags` until 3.5c2).
 *
 *   - The SELECTED entry: the entry of the stored protocol (`entryFor`). No selected entry, no request.
 *   - The address: the provider's `models.endpoint` (config/modelList.ts `modelListTarget`: a path goes to the selected entry's address, the native root for
 *     `kind: ollama`). A provider without one is not asked, except a `kind: ollama` provider when the caller wants its health (`/api/tags` at the native root, the
 *     address Ollama always answers); `/model` shows the listed models then, as in 3.5c1.
 *   - The key of (provider, origin of the URL), loaded and awaited before the request (3.5c1 O5) unless the caller says it is loaded already (the health check
 *     loads it once and then reads the cache), and the approval recipe of SCHEMA 16.3 (pinned in providers/protocol.test.ts).
 *   - fetchModelList, whose redirects go through the helper of every provider request (config/sameOriginFetch.ts): the refused redirect comes back beside the
 *     result.
 */
import { config, getApiKeyForAddress, isEnvReadable } from '../../config/index';
import { originOf } from '../../config/keyOrigin';
import { EMPTY_LIST_REASON, fetchModelListAnswer, modelListGeneration, modelListHeaders, modelListTarget } from '../../config/modelList';
import type { ModelListResult, ModelListTarget } from '../../config/modelList';
import { providerFor } from '../../config/providerRegistry';
import { entryFor } from '../../config/providerRequest';
import type { RedirectRefusal } from '../../config/sameOriginFetch';
import { redirectRefusedError, redirectSubject } from '../../api/requestTarget';
import { safeText } from '../../providers/index';
import { hasPendingProviderChange, providerSelection, readProviderKey, stillSelected } from './providerCommandState';
import type { ProtocolEntry, ProviderConfig } from '../../providers/index';

/** The endpoint the health check asks a `kind: ollama` provider that names none (Ollama's own list; 3.14.0 always asked it). */
export const OLLAMA_TAGS_ENDPOINT = '/api/tags';

export interface ModelListRequestOptions {
  /** A `kind: ollama` provider without `models.endpoint` is asked `/api/tags` at its native root (the health check). Without this it is not asked (`/model`). */
  readonly ollamaTagsWithoutEndpoint?: boolean;
  /** Whether the key of (provider, origin of the URL) is loaded before the request; by default always (3.5c1 O5). */
  readonly loadKey?: (providerId: string, origin: string | null) => boolean;
  /** Re-read the interactive provider file if a keychain wait separated deciding the target from signing. */
  readonly beforeSend?: () => Promise<boolean>;
  /** Called once the request is decided, before the key is loaded (`/model` says "Fetching models from"). */
  readonly onAsk?: (target: ModelListTarget) => void;
}

/** Why nothing was asked: the provider is not in the source, it has no endpoint, or the stored protocol is not one it offers (no selected entry). */
export type ModelListNotAsked = 'no-provider' | 'no-endpoint' | 'no-entry' | 'changed' | 'key-timeout' | 'update-pending';

export type ModelListRequest =
  | { readonly asked: false; readonly why: ModelListNotAsked }
  | {
      readonly asked: true;
      readonly provider: ProviderConfig;
      readonly selected: ProtocolEntry;
      readonly target: ModelListTarget;
      readonly result: ModelListResult;
      /** The redirect fetchModelList did not follow, null when none. */
      readonly refused: RedirectRefusal | null;
    };

/** Asks the model list of `providerId` over its selected entry (see the header of this file). */
export async function requestModelList(providerId: string, options: ModelListRequestOptions = {}): Promise<ModelListRequest> {
  const started = providerSelection();
  const generation = modelListGeneration();
  const changed = () => !stillSelected(started) || generation !== modelListGeneration();
  const provider = providerFor(providerId);
  if (provider === null) return { asked: false, why: 'no-provider' };
  const endpoint = provider.models.endpoint ?? (options.ollamaTagsWithoutEndpoint === true && provider.kind === 'ollama' ? OLLAMA_TAGS_ENDPOINT : null);
  if (endpoint === null) return { asked: false, why: 'no-endpoint' };
  const selected = entryFor(providerId, config.get('protocol'));
  if (selected === null) return { asked: false, why: 'no-entry' };
  if (hasPendingProviderChange(providerId)) return { asked: false, why: 'update-pending' };
  const target = modelListTarget(provider, selected, endpoint);
  options.onAsk?.(target);
  const origin = originOf(target.url);
  // O5 of 3.5c1: the key of (provider, origin of the URL) is in the cache before the request (getApiKey reads only the cache)
  if (target.sendCredentials && (options.loadKey?.(providerId, origin) ?? true)) {
    if (await readProviderKey(providerId, origin) === null) return { asked: false, why: 'key-timeout' };
    if (options.beforeSend && !await options.beforeSend()) return { asked: false, why: 'changed' };
  }
  if (changed()) return { asked: false, why: 'changed' };
  if (hasPendingProviderChange(providerId)) return { asked: false, why: 'update-pending' };
  // SCHEMA 16.3, the recipe pinned in providers/protocol.test.ts: the key of the TARGET origin, and a variable only for an approved triple of that origin
  const key = target.sendCredentials ? getApiKeyForAddress(providerId, target.url) || null : null;
  const approve = (variable: string): boolean => target.sendCredentials && isEnvReadable(providerId, origin, variable);
  const headers = modelListHeaders(provider, target, key, approve, process.env);
  const { result, refused } = await fetchModelListAnswer(provider, target, headers, { cacheIf: () => !changed() });
  if (changed()) return { asked: false, why: 'changed' };
  return { asked: true, provider, selected, target, result, refused };
}

/** Whether Ollama answered (step 3.5c2 O6): a list, an empty list (nothing pulled: running), or a list without a usable id (it answered). */
export function ollamaAnswered(result: ModelListResult): boolean {
  return result.ok || result.reason === EMPTY_LIST_REASON || result.reason === 'no usable model id in the list';
}

/** The notice of an Ollama that stopped answering (O8 f: it names the address it asked). */
export function ollamaNotRespondingNotice(url: string): string {
  return `\u26a0 Ollama is not responding at ${safeText(url, 300)}. Check if it is still running.`;
}

/** The notice of an Ollama that answers again (3.14.0's text). */
export const OLLAMA_BACK_NOTICE = '\u2713 Ollama is back online.';

/**
 * One health check of the ACTIVE provider of kind ollama, every 30 seconds (main.ts): the signed request of `/model` over the selected entry (O6, owner Q4), the
 * key loaded ONCE per (provider, origin) and read from the cache after that. It says each change once: an Ollama that stops answering ("not responding at
 * <url>", or the sentence of a redirect it refused), and one that answers again. No selected entry: no check, nothing said.
 */
export function ollamaHealthCheck(notify: (text: string) => void, request: typeof requestModelList = requestModelList): (providerId: string) => Promise<void> {
  let last: { selection: ReturnType<typeof providerSelection>; down: boolean; loaded: boolean; busy: boolean } | undefined;
  return async (providerId: string): Promise<void> => {
    if (providerId !== config.get('provider')) return;
    if (!last || !stillSelected(last.selection)) last = { selection: providerSelection(), down: false, loaded: false, busy: false };
    const state = last;
    if (state.busy) return;
    state.busy = true;
    let asked: ModelListRequest;
    try {
      asked = await request(providerId, { ollamaTagsWithoutEndpoint: true, loadKey: () => !state.loaded });
    } finally {
      state.busy = false;
    }
    if (last !== state || !stillSelected(state.selection) || !asked.asked) return;
    state.loaded = true;
    if (ollamaAnswered(asked.result)) {
      if (state.down) notify(OLLAMA_BACK_NOTICE);
      state.down = false;
      return;
    }
    if (state.down) return;
    state.down = true;
    if (asked.refused !== null) {
      notify(`\u26a0 ${redirectRefusedError(redirectSubject(providerId, asked.selected), asked.refused).message}`);
      return;
    }
    notify(ollamaNotRespondingNotice(asked.target.url));
  };
}
