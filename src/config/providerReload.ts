/**
 * `reloadProviders()`: the one door through which providers.json becomes the source of the providers (Codeep 4.0, phase 3, step 3.5b1 O1, O5, O12).
 *
 *   1. read the file (config/providerFile.ts `selectProviderSource`): the usable providers, an empty source for a file nobody can read, the built-in set when there is no file;
 *   2. install it through the one rule of runTracker.ts: now when no run is going, else when the last one ends (the newest request wins);
 *   3. after the swap, in both cases: `reconcileSelection()` (the saved provider, model and protocol belong together again; only for a launch that USES the saved choice, see
 *      `ReloadOptions.reconcile`) and, if this process has loaded keys, the key cache is refreshed (config/index.ts `refreshKeyCache`). `reloadProviders` returns only after that for a swap it applied itself; for a deferred swap `trackRun` waits for it before the next
 *      run starts, so the first request after a swap carries its key.
 *
 * ORDER AT AN ENTRY POINT (O12): the source is chosen BEFORE any key is loaded. main.ts calls this first thing after the launch arguments, for every command that asks the registry
 * (the TUI, `review`, `usage`, `keys`, `account`, `provider`), and `loadAllApiKeys` / `loadApiKey` come after it: the address a key is asked for (`keyOriginOf`) is the file's.
 *
 * A source somebody else put into the registry with `setProviderSource` (a test; no production code does) is left alone, and when there is no file and the built-in set is already
 * there nothing is installed and nothing is read: no swap, no reconcile, no key read (a command like `codeep usage` must not touch the keychain). A swap that an earlier reload left
 * waiting for the runs to end is dropped then: the newest request wins (step 3.5b1 review D-1).
 *
 * The saved choice is replaced only for a provider that is really gone, never for one the file HAS but the loader disabled (config/selection.ts), and the notice says so when it is
 * replaced: a provider the user did not choose is a vendor the user did not choose (review E-1).
 */
import { config, reconcileSelection, refreshKeyCache, resolveBaseUrl } from './index';
import { applyProviderSourceWhenIdle, defaultProvidersPath, providerFileNotice, providerFileState, recordProviderFileState, registryIsOurs, selectProviderSource, selectionSwitchNotice } from './providerFile';
import type { ProviderFileState, SelectionSwitch } from './providerFile';
import { currentProviderSource, providerFor } from './providerRegistry';
import { defaultBaseUrlFor } from './providerRequest';
import { cancelDeferredChange, whenSettled } from './runTracker';

export type ReloadStatus = 'applied' | 'deferred' | 'unchanged' | 'foreign-source';

export interface ReloadOptions {
  /**
   * Whether the saved (provider, model, protocol) is put right after the swap (default true). Only a launch that SENDS a request with the saved choice needs it (the TUI, `review --ai`
   * and `--fix`); `usage`, `keys`, `account` and `acp` read the file and leave the shared configuration alone (review F-2).
   */
  readonly reconcile?: boolean;
}

export interface ReloadResult {
  /**
   * applied         the source is installed (and the selection and the key cache are up to date);
   * deferred        a run is going: the source will be installed when the last run ends;
   * unchanged       there is no file and the built-in set is already installed: nothing was done;
   * foreign-source  somebody else's source is in the registry: nothing was done.
   */
  readonly status: ReloadStatus;
  /** The state of the file as it was read. */
  readonly state: ProviderFileState;
  /** The one notice for the user about the file (see `providerFileNotice`) and, when the saved provider had to be replaced, the sentence that says so; or null. Only for an applied swap. */
  readonly notice: string | null;
  /** The saved provider that was replaced by this reload (and by what), or null. */
  readonly switched: SelectionSwitch | null;
}

const sameBase = (a: string | null, b: string | null): boolean => (a ?? '').replace(/\/+$/, '') === (b ?? '').replace(/\/+$/, '');

/**
 * The ids `ollama`, `custom` and `openai` of the file whose address is NOT the one the file gives them because a setting of Codeep 3 still wins (`ollamaUrl`, `customBaseUrl`,
 * `OPENAI_BASE_URL`): `resolveBaseUrl` applies those by id, whatever the file says (3.6 moves them into files). Compared against what the file says, so a setting that agrees is not news.
 */
export function overriddenFileProviders(): string[] {
  const out: string[] = [];
  for (const id of ['openai', 'ollama', 'custom']) {
    if (providerFor(id) === null) continue;
    if (!sameBase(resolveBaseUrl(id, 'openai'), defaultBaseUrlFor(id, 'openai'))) out.push(id);
  }
  return out;
}

export async function reloadProviders(file: string = defaultProvidersPath(), options: ReloadOptions = {}): Promise<ReloadResult> {
  const selection = selectProviderSource(file);
  if (!registryIsOurs()) return { status: 'foreign-source', state: providerFileState(), notice: null, switched: null };
  if (selection.source === currentProviderSource()) {
    // no file and the built-in set is already there: only the state is remembered. The newest request wins, so a swap that an earlier reload left waiting is dropped (review D-1).
    cancelDeferredChange();
    recordProviderFileState(selection.state);
    return { status: 'unchanged', state: selection.state, notice: null, switched: null };
  }
  const outcome: { switched: SelectionSwitch | null } = { switched: null };
  const status = applyProviderSourceWhenIdle(selection, async () => {
    if (options.reconcile !== false) {
      const before = { provider: config.get('provider'), model: config.get('model') };
      const after = reconcileSelection();
      if (after.changed && after.provider !== before.provider) outcome.switched = { from: before, to: { provider: after.provider, model: after.model } };
    }
    await refreshKeyCache();
  });
  if (status === 'deferred') return { status, state: selection.state, notice: null, switched: null };
  await whenSettled();
  const fileNotice = providerFileNotice(selection.state, selection.state.kind === 'file' ? overriddenFileProviders() : []);
  const switchedNotice = outcome.switched === null ? null : selectionSwitchNotice(outcome.switched);
  const notice = fileNotice === null ? switchedNotice : switchedNotice === null ? fileNotice : `${fileNotice}\n${switchedNotice}`;
  return { status, state: selection.state, notice, switched: outcome.switched };
}
