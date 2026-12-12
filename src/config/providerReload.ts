/**
 * `reloadProviders()`: the one door through which providers.json becomes the source of the providers (Codeep 4.0, phase 3, step 3.5b1 O1, O5, O12).
 * `migrateProviders()` (step 3.6a): the migration of a 3.x setup into a MISSING providers.json, which main.ts runs right before it (config/providerMigration.ts).
 *
 *   1. read the file (config/providerFile.ts `selectProviderSource`): the usable providers, an empty source for a file nobody can read, the built-in set when there is no file;
 *   2. install it through the one rule of runTracker.ts: now when no run is going, else when the last one ends (the newest request wins);
 *   3. after the swap, in both cases: the retired model of the saved choice is replaced against the new source (step 3.6a O9), then `reconcileSelection()` (the saved provider, model and protocol belong together again; only for a launch that USES the saved choice, see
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
import { applyRetiredModelReplacement, approveEnvKey, approveEnvKeyForSession, config, envAddressDivergence, migrationInputs, reconcileSelection, refreshKeyCache } from './index';
import { isPlainOrigin, originOf } from './keyOrigin';
import { safeText } from '../providers/index';
import { configStoreKind } from './configStore';
import { CODEEP3_NOTICE, isCodeep3Setup, REJECTED, runProviderMigration } from './providerMigration';
import type { MigrationDeps, MigrationOutcome } from './providerMigration';
import { applyProviderSourceWhenIdle, defaultProvidersPath, providerFileNotice, providerFileState, recordProviderFileState, registryIsOurs, selectChangedProviderSource, selectProviderSource, selectionSwitchNotice } from './providerFile';
import type { ProviderFileState, SelectionSwitch } from './providerFile';
import { currentProviderSource } from './providerRegistry';
import { cancelDeferredChange, whenSettled } from './runTracker';

export type ReloadStatus = 'applied' | 'deferred' | 'unchanged' | 'foreign-source';

export interface ReloadOptions {
  /** Live TUI check: skip unchanged bytes and never treat a missing installed file as a new installation. */
  readonly onlyIfChanged?: boolean;
  /**
   * Whether the saved (provider, model, protocol) is put right after the swap (default true). Only a launch that SENDS a request with the saved choice needs it (the TUI, `review --ai`
   * and `--fix`); `usage`, `keys`, `account` and `acp` read the file and leave the shared configuration alone (review F-2).
   */
  readonly reconcile?: boolean;
  /**
   * Whether the start says that OPENAI_BASE_URL names another address than the file (`openaiBaseUrlNotice`, default true). False on the launch whose migration has just said
   * that it refused OPENAI_BASE_URL, with the command (`migrationAnnouncedOpenaiBaseUrl`): the same fact, once (review I-2).
   */
  readonly envNotice?: boolean;
}

export interface ReloadResult {
  /**
   * applied         the source is installed (and the selection and the key cache are up to date);
   * deferred        a run is going: the source will be installed when the last run ends;
   * unchanged       no file with the built-in set already installed, or a live check read the same file; no swap;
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

/**
 * Whether an address can be printed inside a command a user is told to paste into a shell: a plain origin (keyOrigin.ts `isPlainOrigin`, as `approveCommand` requires) followed by a
 * path of plain segments only; no user name, query or fragment, and exactly as the URL parser reads it. Otherwise the command shows the placeholder "<address>".
 */
function isPlainAddress(address: string): boolean {
  const origin = originOf(address);
  return origin !== null && isPlainOrigin(origin) && address.startsWith(origin) && /^(\/[A-Za-z0-9._~-]+)*$/.test(address.slice(origin.length));
}

/**
 * Step 3.6a O6: OPENAI_BASE_URL is not followed any more (the migration wrote it into the file once). When it is set and its origin is not the origin of the `openai-chat` entry of
 * `openai` in the providers file, the start says so once, with the command that changes the file; null otherwise (not set, blank, the same origin, or a registry without `openai`).
 * The variable's address is shown as its origin (never a user name or a path), through safeText; the command carries the address only when it is plain (as `approveCommand`).
 */
export function openaiBaseUrlNotice(path: string, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  // the same predicate that withholds OPENAI_API_KEY (config/index.ts `envAddressDivergence`), so the notice and the read cannot drift
  const divergence = envAddressDivergence('openai', env);
  if (divergence === null) return null;
  const { value, envOrigin, fileAddress, fileOrigin } = divergence;
  const command = `codeep provider set-url openai --protocol openai-chat ${isPlainAddress(value) ? value : '"<address>"'}`;
  return `OPENAI_BASE_URL is set (${envOrigin === null ? 'not an address Codeep 4 accepts' : safeText(envOrigin, 200)}), but Codeep 4 takes the address of openai from ${safeText(path, 300)} (${safeText(fileOrigin ?? fileAddress, 200)}). Change it with: ${command}`;
}

// ---------------------------------------------------------------- the migration of a 3.x setup (step 3.6a)

/** What 3.x read for the three addresses (config/index.ts, the one reader of those settings). */
export { migrationInputs } from './index';

/** What the migration records and approves through: this program's configuration (config/index.ts). */
export function migrationDeps(file: string = defaultProvidersPath(), env: Readonly<Record<string, string | undefined>> = process.env): MigrationDeps {
  return {
    file,
    inputs: migrationInputs(env),
    persistent: configStoreKind(config) !== 'ephemeral',
    record: (value) => { config.set('migratedAddresses', value); },
    approve: approveEnvKey,
    approveForSession: approveEnvKeyForSession,
  };
}

/**
 * Moves a 3.x setup to providers.json when the file is MISSING (config/providerMigration.ts). main.ts calls it first, before `reloadProviders`, for every launch that asks the
 * registry (decision O1). Touches no key store: what it writes is the file and the configuration's `migratedAddresses`. Never throws.
 *
 * `announce` (the TUI only): a Codeep 3 setup is told ONCE that Codeep 4 has no provider list (`CODEEP3_NOTICE`), and `codeep4NoticeShown` remembers it. Only the TUI, where
 * a person reads it: `codeep usage --json` runs from a status bar every few seconds and would use the one time up on stderr nobody reads.
 */
export function migrateProviders(file: string = defaultProvidersPath(), env: Readonly<Record<string, string | undefined>> = process.env, options: { readonly announce?: boolean } = {}): MigrationOutcome {
  let outcome: MigrationOutcome;
  const deps = migrationDeps(file, env);
  try {
    outcome = runProviderMigration(deps);
  } catch {
    return { status: 'not-missing', notice: null };
  }
  if (!options.announce || config.get('codeep4NoticeShown') === true) return outcome;
  const codeep3 = outcome.status === 'created' || outcome.status === 'unwritten' || (outcome.status === 'empty' && isCodeep3Setup(deps.inputs));
  if (!codeep3) return outcome;
  try { config.set('codeep4NoticeShown', true); } catch { /* shown again next time: better than never */ }
  const notice = outcome.notice === null ? CODEEP3_NOTICE : `${outcome.notice}\n${CODEEP3_NOTICE}`;
  return { ...outcome, notice } as MigrationOutcome;
}

/** Whether this migration's notice already said that OPENAI_BASE_URL was refused (it created the file, or holds it in memory, with `openai: 'rejected'`): see `envNotice`. */
export function migrationAnnouncedOpenaiBaseUrl(outcome: MigrationOutcome): boolean {
  return (outcome.status === 'created' || outcome.status === 'unwritten') && outcome.applied.openai === REJECTED;
}

export async function reloadProviders(file: string = defaultProvidersPath(), options: ReloadOptions = {}): Promise<ReloadResult> {
  if (!registryIsOurs()) return { status: 'foreign-source', state: providerFileState(), notice: null, switched: null };
  const selection = options.onlyIfChanged ? selectChangedProviderSource(file) : selectProviderSource(file);
  if (selection === null) return { status: 'unchanged', state: providerFileState(), notice: null, switched: null };
  if (selection.source === currentProviderSource()) {
    // no file and the built-in set is already there: only the state is remembered. The newest request wins, so a swap that an earlier reload left waiting is dropped (review D-1).
    cancelDeferredChange();
    recordProviderFileState(selection.state);
    applyRetiredModelReplacement();
    return { status: 'unchanged', state: selection.state, notice: null, switched: null };
  }
  const outcome: { switched: SelectionSwitch | null } = { switched: null };
  const status = applyProviderSourceWhenIdle(selection, async () => {
    // a retired model of the saved choice is replaced against the NEW source, before the choice is put right (step 3.6a O9: the `replacedBy` of the file is what counts)
    applyRetiredModelReplacement();
    if (options.reconcile !== false) {
      const before = { provider: config.get('provider'), model: config.get('model') };
      const after = reconcileSelection();
      if (after.changed && after.provider !== before.provider) outcome.switched = { from: before, to: { provider: after.provider, model: after.model } };
    }
    await refreshKeyCache();
  });
  if (status === 'deferred') return { status, state: selection.state, notice: null, switched: null };
  await whenSettled();
  const fileNotice = providerFileNotice(selection.state);
  const envNotice = selection.state.kind === 'file' && options.envNotice !== false ? openaiBaseUrlNotice(selection.state.path) : null;
  const switchedNotice = outcome.switched === null ? null : selectionSwitchNotice(outcome.switched);
  const parts = [fileNotice, envNotice, switchedNotice].filter((part): part is string => part !== null);
  const notice = parts.length === 0 ? null : parts.join('\n');
  return { status, state: selection.state, notice, switched: outcome.switched };
}
