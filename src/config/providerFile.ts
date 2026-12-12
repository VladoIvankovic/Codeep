/**
 * providers.json as the source of the providers (Codeep 4.0, phase 3, step 3.5b1 O1; SCHEMA 1, 18).
 *
 * Until now the registry (providerRegistry.ts) read the 24 built-in templates and nothing else. From this step it reads the user's file when there is one:
 *
 *   the file does not exist     -> `built-in`: the 24 templates. Since step 3.6a a launch that asks the registry MIGRATES first (config/providerMigration.ts), so this is what a
 *                                  library caller (a test) sees, or a launch whose migration could not write: then the migrated providers are the source of that session
 *                                  (`installUnwrittenMigration`; a `file` state with `unwritten` set);
 *   the file loads              -> `file`: the providers of the file that are usable, in the order of the file; `ids()` lists them, `get(id)` answers for them. A provider the
 *                                  loader disabled stays in the STATE (for the list and the notice), not in `ids()`. There is no `displayOrder`: the pickers show the order of the file;
 *   the file cannot be read     -> `unreadable`: an EMPTY source (SCHEMA 1: "no providers load; the client keeps running and shows the path and the parse error"). Invalid JSON, a
 *                                  root that is not a providers document, more than 100 providers, over 1 MiB, not UTF-8, a link to nothing, a folder. The file is never written then;
 *   schemaVersion above 1       -> `file` with `readOnly`: read as well as it can be, never written.
 *
 * `selectProviderSource` reads the file once and returns the source and the state; it changes nothing. Installing the source is `reloadProviders()` (providerReload.ts), which
 * does it only when no run is going (runTracker.ts). The state of the source that is installed is `providerFileState()`.
 *
 * THE FILE IS AN UNTRUSTED, LIVE SOURCE (O11): it can say `id: anthropic, baseUrl: https://evil.example`. Nothing that decides what a key may be sent to reads this registry for
 * that decision: adoption of a 3.x key uses `adoptionOriginOf` (adoptionOrigin.ts), automatic approval of a variable and the cloud use the built-in templates.
 *
 * Imports: src/providers, the registry and the run tracker: no configuration store, no key store, so the compiled package can load it in a bare directory.
 */
import * as os from 'os';
import { loadProvidersFileWithDigest, parse, providersFilePath, safeText, serialize } from '../providers/index';
import type { Diagnostic, FileLoad, LoadedProvider, ParseResult, ProviderConfig } from '../providers/index';
import { BUILT_IN_SOURCE, currentProviderSource, providerFor, providerInfo, setProviderSource } from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import { applyWhenIdle } from './runTracker';
import type { EnumerableProviderSource } from './providerRegistry';

export type ProviderFileKind = 'built-in' | 'file' | 'unreadable';

/** A provider of the file that the loader disabled: it is kept in the file, not used. Text only for display: `reason` is the loader's own sentence, which can quote a word the user wrote (a protocol name), so it is shown through safeText. */
export interface DisabledProviderInfo {
  readonly index: number;
  readonly id: string | null;
  readonly name: string | null;
  readonly reason: string;
}

export interface ProviderFileState {
  readonly kind: ProviderFileKind;
  /** Where the file is (or would be). */
  readonly path: string;
  /** What the loader said: errors and warnings of the file or of its providers. For `unreadable`, why. */
  readonly diagnostics: readonly Diagnostic[];
  /** schemaVersion above the supported one: loaded as well as possible, never written. */
  readonly readOnly: boolean;
  readonly disabled: readonly DisabledProviderInfo[];
  /** What the file looked like when it was read (a writer compares it before writing); null when there was no file to read. */
  readonly stat: { readonly mtimeMs: number; readonly size: number } | null;
  /**
   * The sha256 of the bytes this state was read from (step 3.5b2 O4c), null when no file was loaded. A command that shows the file to the user and then writes it passes the digest of
   * ITS OWN read as `expect` (src/providers/storeFs.ts); the state installed at the start of the program is not that read and is never used for it.
   */
  readonly sha256: string | null;
  /**
   * Step 3.6a O7: the file does NOT exist because the migration could not write it (a read-only folder, a file system without hard links), and these providers are the ones it
   * would hold, used for this session only. The reason, in a few words (no value from a file). Absent otherwise.
   */
  readonly unwritten?: string;
  /**
   * Step 3.5c1: the id of every element of the file by position (null when it has no valid id), so that `/provider` can name the provider a loader warning under
   * `/providers/N/` is about. Display only (through safeText). Absent for the built-in set and an unreadable file.
   */
  readonly providerIds?: readonly (string | null)[];
}

/** Where the file is: `$CODEEP_CONFIG_DIR/providers.json`, else `~/.codeep/providers.json` (SCHEMA 1). */
export function defaultProvidersPath(env: { readonly [name: string]: string | undefined } = process.env, home: string = os.homedir()): string {
  return providersFilePath(env, home);
}

/**
 * A reason, or null: an IDENTIFIER of the provider (its default model, a model id, an alias, a replacement) holds a control, line-separator, bidi or invisible character. The loader
 * keeps identifiers as written and does not say a word (the open rule of 3.5a, SCHEMA rev D: "defaultModel / model id without whitespace or control characters"), and a default model is
 * WRITTEN into the saved settings when the provider becomes the choice, then shown by the status line and sent in the request. Until the loader refuses them, such a provider is
 * disabled here, with this reason, so that the bytes never reach the settings or a terminal (step 3.5b1 review C-CV7).
 * Exported for `codeep provider add|import` (step 3.5b2): a provider this module would disable is never written by them either, so both sides use this one rule.
 */
export function unsafeIdentifier(config: ProviderConfig): string | null {
  const clean = (value: unknown): boolean => typeof value !== 'string' || safeText(value, Number.MAX_SAFE_INTEGER) === value;
  if (!clean(config.defaultModel)) return 'its default model holds control or invisible characters';
  for (const model of config.models.list) {
    if (!clean(model.id)) return 'a model id holds control or invisible characters';
    if (!clean(model.replacedBy)) return 'a model replacement holds control or invisible characters';
    if (model.aliases !== undefined && !model.aliases.every(clean)) return 'a model alias holds control or invisible characters';
  }
  return null;
}

/** The providers of a loaded file that the loader accepted and this module refuses (unsafeIdentifier), by index in the file. */
function unsafeProviders(result: ParseResult): Map<number, string> {
  const out = new Map<number, string>();
  for (const provider of result.providers) {
    if (provider.disabled !== null || provider.config === null) continue;
    const reason = unsafeIdentifier(provider.config);
    if (reason !== null) out.set(provider.index, reason);
  }
  return out;
}

/** The source of a user's file: the usable providers, in file order. */
function sourceOfFile(result: ParseResult, unsafe: ReadonlyMap<number, string>): EnumerableProviderSource {
  const configs = new Map<string, ProviderConfig>();
  for (const provider of result.providers) {
    if (unsafe.has(provider.index)) continue;
    if (provider.disabled === null && provider.config !== null && !configs.has(provider.config.id)) configs.set(provider.config.id, provider.config);
  }
  const ids = Object.freeze([...configs.keys()]);
  return {
    ids: () => ids,
    get: (id: string) => (typeof id === 'string' ? configs.get(id) ?? null : null),
  };
}

/**
 * The source that a providers.json holding these raw elements would give (the same parse, the same rules as a file on disk: `unsafeIdentifier` included). For the migration that could
 * not be written (step 3.6a O7) and for a test harness that wants the registry a migrated file gives.
 */
export function sourceOfElements(elements: readonly unknown[]): EnumerableProviderSource {
  const result = parse(serialize({ schemaVersion: 1, providers: elements }), { client: 'cli' });
  return sourceOfFile(result, unsafeProviders(result));
}

// ---------------------------------------------------------------- the migration that could not be written (step 3.6a O7)

let unwrittenMigration: { readonly path: string; readonly elements: readonly unknown[]; readonly reason: string } | null = null;

/**
 * The providers a migration would have written to `path` and could not (config/providerMigration.ts): while `path` stays missing, `selectProviderSource(path)` gives THEM (state
 * `file`, `unwritten` = the reason), not the built-in set. For this process only; the next launch migrates again.
 */
export function installUnwrittenMigration(path: string, elements: readonly unknown[], reason: string): void {
  unwrittenMigration = { path, elements: JSON.parse(JSON.stringify(elements)) as unknown[], reason };
}

/** Forgets it (tests). */
export function clearUnwrittenMigration(): void {
  unwrittenMigration = null;
}

/** The source of a file nobody can read: it holds no provider. `ids` is there so that it is still an EnumerableProviderSource. */
function emptySource(): EnumerableProviderSource {
  const none: readonly string[] = Object.freeze([]);
  return { ids: () => none, get: () => null };
}

const disabledInfo = (provider: LoadedProvider): DisabledProviderInfo => ({
  index: provider.index,
  id: provider.id,
  name: provider.name,
  reason: provider.disabled?.reason ?? '',
});

export interface Selection {
  readonly source: EnumerableProviderSource;
  readonly state: ProviderFileState;
}

/**
 * Reads the file (once) and decides what the registry reads. Never throws; changes nothing.
 *
 * @param file where the file is (default: `defaultProvidersPath()`); a test passes its own.
 * @param read how the file is loaded (default: `loadProvidersFileWithDigest`, client `cli`: the loader's door, which also gives the sha256 of the bytes it read; step 3.5b2).
 *             A reader that gives no digest leaves `sha256` null.
 */
export function selectProviderSource(
  file: string = defaultProvidersPath(),
  read: (path: string) => FileLoad & { readonly sha256?: string | null } = (path) => loadProvidersFileWithDigest(path, { client: 'cli' }),
): Selection {
  let loaded: FileLoad & { readonly sha256?: string | null };
  try {
    loaded = read(file);
  } catch {
    loaded = { status: 'unreadable', path: file, diagnostics: [{ level: 'error', path: '', message: 'the file cannot be read', code: 'invalid-json' }] };
  }
  if (loaded.status === 'missing') {
    const pending = unwrittenMigration;
    if (pending !== null && pending.path === file) {
      const result = parse(serialize({ schemaVersion: 1, providers: pending.elements }), { client: 'cli' });
      const unsafe = unsafeProviders(result);
      return {
        source: sourceOfFile(result, unsafe),
        state: {
          kind: 'file',
          path: file,
          diagnostics: result.diagnostics,
          readOnly: false,
          disabled: result.providers
            .filter((p) => p.disabled !== null || unsafe.has(p.index))
            .map((p) => (p.disabled !== null ? disabledInfo(p) : { index: p.index, id: p.id, name: p.name, reason: unsafe.get(p.index) as string })),
          stat: null,
          sha256: null,
          unwritten: pending.reason,
          providerIds: result.providers.map((p) => p.id),
        },
      };
    }
    return { source: BUILT_IN_SOURCE, state: { kind: 'built-in', path: file, diagnostics: [], readOnly: false, disabled: [], stat: null, sha256: null } };
  }
  if (loaded.status === 'unreadable') {
    return { source: emptySource(), state: { kind: 'unreadable', path: file, diagnostics: loaded.diagnostics, readOnly: false, disabled: [], stat: null, sha256: null } };
  }
  const sha256 = typeof loaded.sha256 === 'string' ? loaded.sha256 : null;
  if (!loaded.result.fileValid) {
    return { source: emptySource(), state: { kind: 'unreadable', path: file, diagnostics: loaded.result.diagnostics, readOnly: false, disabled: [], stat: loaded.stat, sha256 } };
  }
  const unsafe = unsafeProviders(loaded.result);
  return {
    source: sourceOfFile(loaded.result, unsafe),
    state: {
      kind: 'file',
      path: file,
      diagnostics: loaded.result.diagnostics,
      readOnly: loaded.result.readOnly,
      disabled: loaded.result.providers
        .filter((p) => p.disabled !== null || unsafe.has(p.index))
        .map((p) => (p.disabled !== null ? disabledInfo(p) : { index: p.index, id: p.id, name: p.name, reason: unsafe.get(p.index) as string })),
      stat: loaded.stat,
      sha256,
      providerIds: loaded.result.providers.map((p) => p.id),
    },
  };
}

let current: ProviderFileState | null = null;
/** The source this module put into the registry last (the built-in set until it has installed another). */
let installed: ProviderSource = BUILT_IN_SOURCE;

/**
 * Whether the registry holds the source THIS module installed, or the built-in set (the base: `resetProviderSource` puts it back). A source that somebody else put there with
 * `setProviderSource` (a test; no production code does) is not ours to replace: `reloadProviders` leaves it alone.
 */
export function registryIsOurs(): boolean {
  const now = currentProviderSource();
  return now === installed || now === BUILT_IN_SOURCE;
}

/** The state of the source the registry reads now (`built-in` until a file has been selected and installed). */
export function providerFileState(): ProviderFileState {
  if (current === null) current = { kind: 'built-in', path: defaultProvidersPath(), diagnostics: [], readOnly: false, disabled: [], stat: null, sha256: null };
  return current;
}

/** Records the state of the source that was just installed (providerReload.ts). */
export function recordProviderFileState(state: ProviderFileState): void {
  current = state;
}

/**
 * Installs the source (and records its state) when no tracked run is going, else when the last one ends (runTracker.ts, O5). 'applied' or 'deferred'. Only the newest deferred
 * selection is ever installed. `after` runs once the swap is done, whether it was applied now or later (config/providerReload.ts: re-select the stored provider, refresh the key cache).
 */
export function applyProviderSourceWhenIdle(selection: Selection, after?: () => void | Promise<void>): 'applied' | 'deferred' {
  return applyWhenIdle({
    swap: () => {
      setProviderSource(selection.source);
      installed = selection.source;
      recordProviderFileState(selection.state);
    },
    ...(after ? { after } : {}),
  });
}

// ---------------------------------------------------------------- a provider the file has but the registry does not hold

/** The state of the file source THIS module installed and the registry reads now, or null (the built-in set, or somebody else's source: there is no file to speak of). */
function installedFileState(): ProviderFileState | null {
  if (currentProviderSource() !== installed) return null;
  const state = providerFileState();
  return state.kind === 'built-in' ? null : state;
}

/** A live TUI check reads the bytes once, including after an atomic rename. Do not
 * replace an unchanged source (a swap also reconciles the selection and reads the keychain).
 * Losing a file mid-session is not a first launch: do not silently route to built-in addresses. */
export function selectChangedProviderSource(file: string): Selection | null {
  const before = installedFileState();
  let read = loadProvidersFileWithDigest(file, { client: 'cli' });
  if (read.status === 'missing') {
    if (before === null || before.unwritten !== undefined) return null;
    read = { status: 'unreadable', path: file, sha256: null, diagnostics: [{ level: 'error', path: '', code: 'invalid-json', message: 'the file no longer exists' }] };
  }
  if (before?.path === file) {
    if (read.sha256 !== null && read.sha256 === before.sha256) return null;
    // I/O failures have no bytes to hash. Still retry the read on every open.
    if (read.status === 'unreadable' && before.kind === 'unreadable' && before.sha256 === null && read.diagnostics[0]?.message === before.diagnostics[0]?.message) return null;
  }
  return selectProviderSource(file, () => read);
}

/** The same, for `/provider` (step 3.5c1 O1): the disabled providers and the loader's warnings it shows belong to the file the registry reads NOW, never to a stale state. */
export function installedProviderFileState(): ProviderFileState | null {
  return installedFileState();
}

/** The sentence of providers.json that cannot be read (`why` is the loader's error). */
const unreadableSentence = (where: string, why: string): string =>
  `Codeep could not read ${where}: ${safeText(why, 200)}. No providers were loaded, so there is no provider to send this to. Fix the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`;
/** The sentence of providers.json that holds no provider the CLI can use. */
const noneUsableSentence = (where: string): string => `${where} lists no provider that Codeep can use. Add one to the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`;

/**
 * Why the registry offers no provider at all (step 3.5c1 O1, O2, O7: `/provider` and `/model` say this instead of an empty picker): the two sentences of a request whose
 * provider the file does not give (`unavailableProviderSentence`), or, when the registry is not the file's, that nothing is loaded.
 */
export function emptyRegistrySentence(): string {
  const state = installedFileState();
  if (state === null) return 'No providers are loaded, so there is no provider to choose.';
  const where = safeText(state.path, 300);
  if (state.kind === 'unreadable') return unreadableSentence(where, state.diagnostics.find((d) => d.level === 'error')?.message ?? 'the file cannot be read');
  return noneUsableSentence(where);
}

/** Why the loader disabled a provider that the file HAS. */
export interface DisabledInFile {
  readonly reason: string;
  readonly path: string;
}

/**
 * The loader's reason for a provider that providers.json names with this id and DISABLED (a typo in a protocol, a missing field, key material), or null: the registry holds the id,
 * the file has no such provider or the registry is not the one the file gave. Such a provider is not gone: the user fixes the file and it is back, so the saved choice must wait
 * for it (config/selection.ts, `getCurrentProvider`) instead of being replaced for good (step 3.5b1 review E-1).
 */
export function disabledInFile(id: unknown): DisabledInFile | null {
  if (typeof id !== 'string' || id === '') return null;
  const state = installedFileState();
  if (state === null || providerFor(id) !== null) return null;
  const hit = state.disabled.find((p) => p.id === id);
  return hit === undefined ? null : { reason: hit.reason, path: state.path };
}

/**
 * The sentence for a request whose stored provider the registry does not hold WHILE the registry is the one providers.json gave (a file nobody can read, a provider the file
 * disabled, a provider that is not in the file, a file that lists none). It names the file and the reason and says what to do; it replaces "API key not configured" /
 * "Provider X does not support Y protocol", which name neither. null when the registry is the built-in set or somebody else's source (nothing to say about a file), or when the
 * provider is held (the old sentences are then true). Never a value from the file: the path, the id and the loader's reason go through safeText (step 3.5b1 review E-2).
 */
export function unavailableProviderSentence(providerId: string): string | null {
  const state = installedFileState();
  if (state === null || providerFor(providerId) !== null) return null;
  const where = safeText(state.path, 300);
  const id = safeText(String(providerId), 60);
  const again = 'Fix the file, then reopen /provider in the TUI when no run is active, or restart Codeep.';
  if (state.kind === 'unreadable') {
    return unreadableSentence(where, state.diagnostics.find((d) => d.level === 'error')?.message ?? 'the file cannot be read');
  }
  const off = state.disabled.find((p) => p.id === providerId);
  if (off !== undefined) return `Provider ${id} is disabled in ${where}: ${safeText(off.reason, 120)}. ${again}`;
  const source = currentProviderSource() as EnumerableProviderSource;
  const any = typeof source.ids === 'function' && source.ids().length > 0;
  return any
    ? `Provider ${id} is not in ${where}. Choose a listed provider with /login. To use this one, add it to the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`
    : noneUsableSentence(where);
}

/** What the saved choice was and became when the provider of the choice had to be replaced (config/providerReload.ts). */
export interface SelectionSwitch {
  readonly from: { readonly provider: string; readonly model: string };
  readonly to: { readonly provider: string; readonly model: string };
}

/**
 * The one sentence that says the saved provider was replaced (step 3.5b1 review E-1, C-CV8): a switch that nobody is told about is a provider and a vendor the user did not choose.
 * Called after the new source is installed. Ids and models go through safeText (a model can be a string the user typed); never a value of the file.
 */
export function selectionSwitchNotice(change: SelectionSwitch): string {
  const state = installedFileState();
  const from = safeText(change.from.provider, 60);
  const to = safeText(change.to.provider, 60);
  const held = providerInfo(change.from.provider);
  const why = held !== null ? `${from} cannot be used by this version of Codeep` : state !== null ? `${from} is not in ${safeText(state.path, 300)}` : `${from} is not available`;
  // a provider with no default model (a custom endpoint: the model is chosen with /model) gets no empty parentheses
  const withModel = (who: string, model: string): string => (model === '' ? who : `${who} (${safeText(model, 80)})`);
  // nothing was chosen before (Codeep 4 starts with no provider): there is nothing it switched from
  if (change.from.provider === '') return `Codeep now uses ${withModel(to, change.to.model)}${state !== null ? `, from ${safeText(state.path, 300)}` : ''}.`;
  return `Codeep switched from ${withModel(from, change.from.model)} to ${withModel(to, change.to.model)}: ${why}.`;
}

// ---------------------------------------------------------------- the notice

const MAX_LISTED = 5;
const shown = (text: string | null): string => (text === null ? '(no id)' : safeText(text, 60));

/**
 * The one notice the start of a session shows about the file (O1), or null when there is nothing to say: the file is unreadable, read only, or has providers that are not used or
 * errors. Plain text, lines separated by "\n". Names, positions and the loader's reason; every piece that comes from the file goes through safeText (terminal-safe), and no key,
 * header or address is ever quoted. (Until step 3.6a it also named the providers whose address a 3.x setting still decided; no setting decides an address any more: the sentence
 * about a different OPENAI_BASE_URL is config/providerReload.ts `openaiBaseUrlNotice`.)
 */
export function providerFileNotice(state: ProviderFileState): string | null {
  if (state.kind === 'built-in') return null;
  const lines: string[] = [];
  const where = safeText(state.path, 300);
  if (state.kind === 'unreadable') {
    const why = state.diagnostics.find((d) => d.level === 'error')?.message ?? 'the file cannot be read';
    lines.push(`Codeep could not read ${where}: ${why}.`);
    lines.push('No providers were loaded; Codeep will not change the file.');
    return lines.join('\n');
  }
  if (state.readOnly) {
    lines.push(`${where} was written by a newer version of Codeep. It is read as well as it can be and Codeep will not change it.`);
  }
  if (state.disabled.length > 0) {
    const listed = state.disabled.slice(0, MAX_LISTED).map((p) => `${p.id === null ? `#${p.index}` : shown(p.id)} (${safeText(p.reason, 120)})`);
    const more = state.disabled.length > MAX_LISTED ? `, and ${state.disabled.length - MAX_LISTED} more` : '';
    lines.push(`${state.disabled.length === 1 ? '1 provider' : `${state.disabled.length} providers`} in ${where} cannot be used: ${listed.join('; ')}${more}.`);
  }
  const errors = state.diagnostics.filter((d) => d.level === 'error').length;
  if (errors > 0 && state.disabled.length === 0) lines.push(`${errors === 1 ? '1 error' : `${errors} errors`} in ${where}: ${safeText(state.diagnostics.find((d) => d.level === 'error')?.message ?? '', 200)}.`);
  return lines.length === 0 ? null : lines.join('\n');
}
