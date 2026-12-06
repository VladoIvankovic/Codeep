/**
 * `codeep provider`: the providers of providers.json, seen and changed from the command line (Codeep 4.0, phase 3, step 3.5b2; SCHEMA 1, 2, 3, 4.5, 6, 16, 18).
 *
 *   codeep provider list [--json]
 *   codeep provider show <id> [--json]
 *   codeep provider add <id> --name <name> --url <address> [--protocol openai-chat|anthropic] [--model <default model>] [--kind generic|openrouter|ollama|google] [--env-key NAME ...] [--yes]
 *   codeep provider add --template <built-in id> [<new id>] [--yes]
 *   codeep provider import <file | -> [--yes]
 *   codeep provider remove <id> [--position N] [--yes]
 *   codeep provider set-url <id> [--protocol <name>] <address> [--move-key] [--yes]
 *
 * THE COMMAND IS THIN. Everything that writes the file is the library of 3.5b1 (src/providers/store.ts, storeFs.ts) with what 3.5b2 added to it (batch, remove-at, expect); what is
 * here is the text, the questions and the order. Every command that writes:
 *   1. reads the file ITSELF, once (`loadProvidersFileWithDigest`): the preview is printed from those bytes and their sha256 is the `expect` of the write (the state `main()` installed at
 *      the start is not what the user saw). No file: the preview is against the 24 built-in templates the file will be created with, and `expect` is "there was no file";
 *   2. checks the change with the pure `applyOperation` (a dry run: nothing that the writer would refuse is ever offered) and prints the preview on stderr;
 *   3. asks y/N on stderr (only `y`, `Y` or `yes` is a yes; an empty line and EOF are no; Ctrl-C stops the whole command, also after an earlier yes), or takes `--yes`; without
 *      `--yes` and without a terminal to ask on it writes NOTHING;
 *   4. writes through `updateProvidersFile` with `expect` (a file that changed while the user was deciding is never written over: "run the command again");
 *   5. only after a write that succeeded: the approvals the user typed (`add`), the key move the user agreed to (`set-url`), and, when the ACTIVE provider was touched, the reload of
 *      the providers (`reloadProviders`, reconcile) and the one sentence that says what Codeep switched to.
 * stdout carries only what the command states (the list, `--json`, the confirmations); stderr carries the previews, questions, warnings, refusals and the switch sentence.
 *
 * WHAT IT NEVER DOES: print the value of a key or of an environment variable (only names and addresses); print a byte of the file that has not gone through `safeText` (a name, a
 * reason, a header name, an address of the file can hold escape sequences or bidi controls); echo a word the user typed in a REFUSAL (a key pasted where an id belongs would land in
 * the scrollback; review G-1 of 3.4); approve an environment variable the user did not type (`import` approves nothing, `add` approves what was typed for the address that was typed,
 * `add --template` under a new id approves the template's variables for the template's address, SCHEMA 16.3); move a key without `--move-key` or a "y" to that very question
 * (`--yes` alone never does); write a provider the loader or `unsafeIdentifier` would disable, or (import) one with an entry it does not know; take a key (there is no --key:
 * keys go in with /login). Key material that is ALREADY in the file is said before a write (it stays, and the backup copies it).
 * The ids `openai`, `ollama` and `custom` are ordinary providers since step 3.6a: their address is in the file (the migration put the 3.x setting there once), so add, import and
 * set-url treat them like any other id (the rules of trust above still hold: an import approves nothing, a key moves only on a yes to that question).
 * There is no lock between two programs that write the file at the same moment (Node has none); the window is the one call before the rename (storeFs.ts "THE LIMIT").
 * The TUI rereads providers.json when /provider or /provider list opens with no run active; it does not watch the file.
 */
import { createInterface } from 'readline';
import type { Interface } from 'readline';
import {
  adoptionOriginFor, approveEnvKey, config, getConfiguredProviders, isEnvApproved, keyOriginOf, legacyKeyHeld, loadAllApiKeys, moveApiKeySlot, storedKeyOrigins,
  withheldEnvReason,
} from '../config/index.js';
import { configStoreKind } from '../config/configStore.js';
import { IDENTITY_MODEL_MAX, identityModelFor, oneLine } from '../config/identityName.js';
import { approveCommand, autoApproved, describeTriple, ENV_NAME } from '../config/keyApproval.js';
import type { ApprovedTriple } from '../config/keyApproval.js';
import { originOf } from '../config/keyOrigin.js';
import { isPlainHttp } from '../config/plainHttp.js';
import { defaultProvidersPath, selectionSwitchNotice, unsafeIdentifier } from '../config/providerFile.js';
import { BUILT_IN_SOURCE, DECLARATION_ORDER, UNUSABLE_RESPONSES_ONLY } from '../config/providerRegistry.js';
import { migrationDeps, migrationInputs, reloadProviders } from '../config/providerReload.js';
import { templateElement } from '../config/providerSeed.js';
import { afterMigrationCreated, appliedParts, migratedElements } from '../config/providerMigration.js';
import type { MigratedElements } from '../config/providerMigration.js';
import {
  applyOperation, effectiveAuth, implementedProtocols, indexOfProvider, loadProvidersFile, loadProvidersFileWithDigest, MAX_FILE_BYTES, normalizeBaseUrl,
  parse, rawProtocolIndex, safeText, sameOrigin, serialize, updateProvidersFile,
} from '../providers/index.js';
import type { ExpectedFile, JsonRoot, LoadedProvider, Operation, ParseResult, ProtocolEntry, ProviderConfig, SingleOperation, StoreResult } from '../providers/index.js';

// ---------------------------------------------------------------- input and output

export interface ProviderIO {
  /** stdout: only what the command states (lists, --json, confirmations). */
  log(line: string): void;
  /** stderr: previews, questions' context, warnings, refusals, the switch sentence. */
  error(line: string): void;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether stdin is a terminal: without one, and without --yes, nothing is written. */
  isTTY: boolean;
  /** Interactive host; never stdin. Only an already-reviewed mutation may enter commit(). */
  panel?: {
    expectedRevision?: string | null;
    commit(change: () => Promise<number>, touchedIds: readonly string[]): Promise<number>;
    onFileWritten(): void;
    /** The interactive host bounds its wait and fences the provider if an authorized native move is still running. */
    moveKey?: typeof moveApiKeySlot;
  };
  /** The optional alternative declines only this part; an interruption cancels the whole write. */
  ask(question: string, alternative?: 'skip' | 'keep-key'): Promise<string | null>;

  /** True once the user pressed Ctrl-C at a question: the command stops and writes NOTHING (not even what an earlier question accepted; review B-1). */
  interrupted?(): boolean;
  /** All of stdin up to `limit` bytes; `over` when there was more (reading stops there), `failed` when the stream failed. */
  readStdin?(limit: number): Promise<{ bytes: Buffer; over: boolean; failed: boolean }>;
  /** Where providers.json is (default: `defaultProvidersPath()`). */
  file?: string;
  /** Releases stdin when the command is done. */
  close?(): void;
}

/** Reads `stream` until it ends, stopping (and not keeping the rest in memory) as soon as more than `limit` bytes came. */
export function readLimited(stream: NodeJS.ReadableStream, limit: number): Promise<{ bytes: Buffer; over: boolean; failed: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (over: boolean, failed: boolean): void => {
      if (done) return;
      done = true;
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      if (over || failed) {
        stream.pause();
        (stream as unknown as { destroy?: () => void }).destroy?.();
      }
      resolve({ bytes: over || failed ? Buffer.alloc(0) : Buffer.concat(chunks), over, failed });
    };
    const onData = (chunk: Buffer | string): void => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += bytes.length;
      if (total > limit) { finish(true, false); return; }
      chunks.push(bytes);
    };
    const onEnd = (): void => finish(false, false);
    const onError = (): void => finish(false, true);
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
    stream.resume();
  });
}

/** The input and output of a real process (or of the streams a test gives): questions on `stderr`, answers from `stdin`, one readline for all the questions of a run. */
export function createProviderIO(streams: { stdin: NodeJS.ReadableStream & { isTTY?: boolean }; stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream; env?: Readonly<Record<string, string | undefined>> }): ProviderIO {
  const isTTY = streams.stdin.isTTY === true;
  let reader: Interface | null = null;
  let ended = false;
  let interrupted = false;
  const open = (): Interface => {
    if (reader === null) {
      reader = createInterface({ input: streams.stdin, output: streams.stderr, terminal: isTTY });
      reader.on('close', () => { ended = true; });
      // Ctrl-C at the question is a no, not a crash: the interface closes and the pending question resolves with null
      reader.on('SIGINT', () => { interrupted = true; ended = true; reader?.close(); });
    }
    return reader;
  };
  return {
    log: (line) => { streams.stdout.write(`${line}\n`); },
    error: (line) => { streams.stderr.write(`${line}\n`); },
    env: streams.env ?? process.env,
    isTTY,
    ask: (question) => new Promise((resolve) => {
      if (ended) { resolve(null); return; }
      const rl = open();
      let settled = false;
      const onClose = (): void => { if (!settled) { settled = true; resolve(null); } };
      rl.once('close', onClose);
      rl.question(question, (answer) => {
        if (settled) return;
        settled = true;
        rl.removeListener('close', onClose);
        resolve(answer);
      });
    }),
    interrupted: () => interrupted,
    readStdin: (limit) => readLimited(streams.stdin, limit),
    close: () => { reader?.close(); },
  };
}

const processIO = (): ProviderIO => createProviderIO({ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });

/** Only `y`, `Y` and `yes` are a yes (the line as typed, without its line ending). Anything else, an empty line, EOF and Ctrl-C (null) are no. */
export function isYes(answer: string | null): boolean {
  if (answer === null) return false;
  const line = answer.replace(/\r?\n$/, '');
  return line === 'y' || line === 'Y' || line === 'yes';
}

// ---------------------------------------------------------------- the words of the command

const RELOAD_HINT = 'Codeep does not watch providers.json. The TUI rereads it before a run starts from idle; open /provider to review changes.';

export const PROVIDER_USAGE = [
  'Usage:',
  '  codeep provider list [--json]',
  '  codeep provider show <id> [--json]',
  '  codeep provider add <id> --name <name> --url <address> [--protocol openai-chat|anthropic] [--model <default model>]',
  '                      [--kind generic|openrouter|ollama|google] [--env-key NAME ...] [--yes]',
  '  codeep provider add --template <built-in id> [<new id>] [--yes]',
  '  codeep provider import <file | -> [--yes]',
  '  codeep provider remove <id> [--position N] [--yes]',
  '  codeep provider set-url <id> [--protocol <name>] <address> [--move-key] [--yes]',
  '',
  'The providers are in providers.json (~/.codeep/providers.json, or $CODEEP_CONFIG_DIR/providers.json). Codeep creates it at its first start',
  'from its 24 built-in providers, with the addresses your Codeep 3 settings gave openai, custom and ollama (OPENAI_BASE_URL, customBaseUrl,',
  'ollamaUrl); from then on every address is the one in the file. A change is shown first and asked about (y/N); --yes answers',
  'yes for a script, but never moves a stored key (that takes --move-key) and never approves an environment variable you did not type',
  '(a built-in template added under a new id brings its own variables, approved for the template\'s own address, as the template itself is).',
  'Without --yes and without a terminal to ask on, nothing is written. `import -` reads the file from stdin and needs --yes.',
  'Keys are not given here: store a key with /login. An environment variable supplies a key only for an address it is approved for',
  '(codeep keys approve).',
  RELOAD_HINT,
  'Two programs that change the file at the same moment are not locked out of each other: the change made in the last moment',
  'before the other one writes can be lost.',
].join('\n');


const NEEDS_YES = 'Nothing was written: this command needs --yes when it cannot ask (stdin is not a terminal).';
const DECLINED = 'Nothing was written.';
const ID_SHAPE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const BAD_ID = 'That is not a provider id (lower-case letters, digits, ".", "_" and "-", at most 48, starting with a letter or a digit).';
// gemini is a protocol of the schema that this client does not implement: a provider added with it would come out disabled, which the library refuses (review C-CV1)
const PROTOCOLS_ADD = ['openai-chat', 'anthropic'] as const;
const KINDS = ['generic', 'openrouter', 'ollama', 'google'] as const;
/** Display text from a file or a flag: on one line, control / bidi / invisible characters out, cut. */
const shown = (text: unknown, max = 80): string => safeText(oneLine(String(text ?? ''), max), max);
const shownPath = (path: string): string => safeText(path, 300);
// Panels page the full validated address; terminal output retains its historical column bound.
const previewAddress = (io: ProviderIO, address: string): string => safeText(address, io.panel ? Infinity : 200);

// ---------------------------------------------------------------- arguments

interface Args {
  positional: string[];
  values: Map<string, string[]>;
  flags: Set<string>;
}

/** Splits `args` into words and options. The options a command takes are given; anything else is a usage error (the word is not repeated: it may be a pasted key). */
function parseArgs(args: readonly string[], valueOptions: readonly string[], flagOptions: readonly string[], repeatable: readonly string[] = []): Args | string {
  const out: Args = { positional: [], values: new Map(), flags: new Set() };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-' || !arg.startsWith('-')) { out.positional.push(arg); continue; }
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    if (flagOptions.includes(name) && name === arg) { out.flags.add(name); continue; }
    if (!valueOptions.includes(name)) return 'Unknown option (see codeep provider --help).';
    const value = name === arg ? args[++i] : arg.slice(eq + 1);
    if (value === undefined) return `${name} needs a value.`;
    const list = out.values.get(name) ?? [];
    if (list.length > 0 && !repeatable.includes(name)) return `${name} is given twice.`;
    list.push(value);
    out.values.set(name, list);
  }
  return out;
}
const one = (args: Args, name: string): string | undefined => args.values.get(name)?.[0];

// ---------------------------------------------------------------- the file, as one read

interface FileView {
  readonly path: string;
  /** `missing`: no file yet, the view is the 24 templates it will be created with. */
  readonly kind: 'file' | 'missing' | 'unreadable';
  readonly readOnly: boolean;
  /** For `unreadable`: the loader's reason (safe text). */
  readonly reason: string | null;
  /** The digest of the bytes read (the `expect` of a write), null when there was no file. */
  readonly sha256: string | null;
  readonly root: JsonRoot;
  readonly result: ParseResult;
  /**
   * `missing` only: what the migration of this setup would write (step 3.6a O2: the ONE function that makes a new file, `migratedElements`, with the same inputs as the migration of
   * main.ts). The command creates the file from these elements, and after it did, records and approves exactly as the migration does (`afterMigrationCreated`). null otherwise.
   */
  readonly migration: MigratedElements | null;
}

/**
 * Reads providers.json ONCE: what the command shows and what it passes as `expect` come from these bytes (step 3.5b2 O4c). A missing file (main.ts migrates first, so: one the
 * migration could not write, or a command run without main) is shown as the file the migration would create.
 */
function readView(path: string, env: ProviderIO['env']): FileView {
  const load = loadProvidersFileWithDigest(path, { client: 'cli' });
  if (load.status === 'missing') {
    const migration = migratedElements(migrationInputs(env));
    const root: JsonRoot = { schemaVersion: 1, providers: JSON.parse(JSON.stringify(migration.elements)) as unknown[] };
    return { path, kind: 'missing', readOnly: false, reason: null, sha256: null, root, result: parse(serialize(root), { client: 'cli' }), migration };
  }
  const empty: JsonRoot = { schemaVersion: 1, providers: [] };
  if (load.status === 'unreadable') {
    return { path, kind: 'unreadable', readOnly: false, reason: safeText(load.diagnostics[0]?.message ?? 'it cannot be read', 200), sha256: null, root: empty, result: parse(serialize(empty)), migration: null };
  }
  if (!load.result.fileValid) {
    const why = load.result.diagnostics.find((d) => d.level === 'error')?.message ?? 'it is not a providers document';
    return { path, kind: 'unreadable', readOnly: false, reason: safeText(why, 200), sha256: load.sha256, root: empty, result: parse(serialize(empty)), migration: null };
  }
  return { path, kind: 'file', readOnly: load.result.readOnly, reason: null, sha256: load.sha256, root: load.result.root as JsonRoot, result: load.result, migration: null };
}

/** The elements a write creates the file from when there is none (the migration's), as a fresh copy; undefined when the file exists. */
const seedOf = (view: FileView): unknown[] | undefined => (view.kind === 'missing' && view.migration !== null ? (JSON.parse(JSON.stringify(view.migration.elements)) as unknown[]) : undefined);
const seedCount = (view: FileView): number => view.migration?.elements.length ?? 0;

/** What the writer must see to write over exactly this view. */
const expectOf = (view: FileView): ExpectedFile => (view.kind === 'missing' ? { missing: true } : { sha256: view.sha256 as string });

/** Why a view cannot be written, or null. */
function unwritable(view: FileView, panel?: { expectedRevision?: string | null }): string | null {
  if (panel?.expectedRevision !== undefined && view.sha256 !== panel.expectedRevision) return 'Providers changed. Reopen the wizard to review the current file.';
  if (panel && view.kind === 'missing') return 'Nothing was written: providers.json is missing. Restore it, or restart Codeep for first-run setup.';
  if (view.kind === 'unreadable') return `Nothing was written: Codeep cannot read ${shownPath(view.path)} (${view.reason}) and does not change a file it cannot read.`;
  if (view.readOnly) return `Nothing was written: ${shownPath(view.path)} was written by a newer version of Codeep; this version only reads it.`;
  // the file would be created from the migration's elements, but a throw-away configuration holds the DEFAULTS, not the user's customBaseUrl and ollamaUrl: a file created now would
  // freeze the wrong addresses for good (review C-CV2 of 3.6a, for this command too: verification VC-1)
  if (view.kind === 'missing' && configStoreKind(config) === 'ephemeral') {
    return `Nothing was written: ${shownPath(view.path)} does not exist yet, and this session cannot read your settings (the settings folder cannot be written), so it would be created with the wrong addresses. Run the command again when Codeep can save settings.`;
  }
  return null;
}

// ---------------------------------------------------------------- what a provider of the file is, for the user

interface Address {
  readonly protocol: string;
  readonly address: string;
  readonly origin: string | null;
}

interface Variable {
  readonly name: string;
  readonly set: boolean;
  /** For the origin the provider sends to now; null when that is not known (the provider is not in use). */
  readonly approved: boolean | null;
  /** Why this shell does not read it for that origin although it is set (config/index.ts `withheldEnvReason`), or null. Not part of the JSON. */
  readonly withheld: string | null;
}

interface Row {
  readonly position: number;
  readonly id: string | null;
  readonly name: string;
  readonly active: boolean;
  readonly status: 'ok' | 'disabled' | 'unusable' | 'duplicate';
  readonly reason: string | null;
  readonly duplicateOf: number | null;
  readonly addresses: readonly Address[];
  readonly storedKeyOrigins: readonly string[];
  /** A key of Codeep 3 that the first start binds (not adopted yet): the address it will be bound to, '' when it has none. null when there is none. */
  readonly keyFromCodeep3: string | null;
  readonly variables: readonly Variable[];
  /** A built-in id whose entries send somewhere else than the built-in provider: the foreign origins, the built-in name and origin. */
  readonly builtInElsewhere: { readonly origins: readonly string[]; readonly builtInName: string; readonly builtInOrigin: string | null } | null;
  /** Protocol names of entries this version does not know (skipped by the loader, kept in the file): names only, never their addresses or headers (review A-2). */
  readonly unknownEntries: readonly string[];
  readonly config: ProviderConfig | null;
  readonly raw: unknown;
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isSet = (env: ProviderIO['env'], name: string): boolean => Object.prototype.hasOwnProperty.call(env, name) && nonEmpty(env[name]);

/** Whether the CLI can store a protocol of this provider (`openai-chat` or `anthropic`): the registry's `unusable` rule (providerRegistry.ts offeredFrom), for a config of the file. */
const cliCanUse = (config: ProviderConfig): boolean => implementedProtocols(config.protocols, 'cli').some((e) => e.protocol === 'openai-chat' || e.protocol === 'anthropic');

/** The built-in template's origins and name for a built-in id (read from the bundled templates, never from the file). */
function builtInOf(providerId: string): { origins: Set<string>; name: string; first: string | null } | null {
  if (!DECLARATION_ORDER.includes(providerId)) return null;
  const template = BUILT_IN_SOURCE.get(providerId);
  if (template === null) return null;
  const origins = new Set<string>();
  let first: string | null = null;
  for (const entry of template.protocols) {
    const o = originOf(entry.baseUrl);
    if (o !== null) { origins.add(o); first ??= o; }
  }
  return { origins, name: template.name, first };
}

function addressesOf(config: ProviderConfig | null, max = 200): Address[] {
  if (config === null) return [];
  return config.protocols.map((e) => ({ protocol: e.protocol, address: safeText(e.baseUrl, max), origin: originOf(e.baseUrl) }));
}

function elsewhere(providerId: string | null, addresses: readonly Address[]): Row['builtInElsewhere'] {
  if (providerId === null) return null;
  const builtIn = builtInOf(providerId);
  if (builtIn === null) return null;
  const foreign = [...new Set(addresses.map((a) => a.origin).filter((o): o is string => o !== null && !builtIn.origins.has(o)))];
  return foreign.length === 0 ? null : { origins: foreign.map((o) => safeText(o, 200)), builtInName: shown(builtIn.name), builtInOrigin: builtIn.first };
}

function variablesOf(io: ProviderIO, providerId: string, config: ProviderConfig, origin: string | null): Variable[] {
  return config.envKey.map((name) => {
    const set = isSet(io.env, name);
    return { name: safeText(name, 64), set, approved: origin === null ? null : isEnvApproved(providerId, origin, name), withheld: set && origin !== null ? withheldEnvReason(name, origin, io.env) : null };
  });
}

/**
 * The ids of the file that the 3.x index (`configuredProviderIds`) names, have no slot, and whose 3.x record may hold a key (step 3.5c3b Q11, keyStore legacyKeyHeld):
 * only those are "a key from Codeep 3". 3.14.0's /login stored '' for Ollama and the custom endpoint, and such a record is no key waiting for the first start; a
 * keychain that cannot be read keeps the old answer (review C-5). This is the ONE place list and show read the secure storage, a named relaxation of 3.5b2 O12: the
 * keychain account of the bare id, one read per such id (for `show`, only the id shown: `only`), with no probe item written and no log line (review F-1); an id with a
 * slot, or one the old index does not name, is never read. Nothing is adopted, written or deleted.
 */
async function legacyKeysHeld(view: FileView, only?: string): Promise<Set<string>> {
  const configured = new Set(getConfiguredProviders().map((p) => p.id));
  const held = new Set<string>();
  const asked = new Set<string>();
  for (const p of view.result.providers) {
    if (p.id === null || (only !== undefined && p.id !== only)) continue;
    if (asked.has(p.id) || !configured.has(p.id) || storedKeyOrigins(p.id).length > 0) continue;
    asked.add(p.id);
    if (await legacyKeyHeld(p.id)) held.add(p.id);
  }
  return held;
}

/** Every element of the file as a row (disabled, duplicate and unusable ones included), in file order. Reads no key, only the non-secret index and `held` (legacyKeysHeld). */
function rowsOf(io: ProviderIO, view: FileView, held: ReadonlySet<string>): Row[] {
  const providers = view.result.providers;
  const active = config.get('provider');
  const configured = new Set(getConfiguredProviders().map((p) => p.id));
  const firstIndex = new Map<string, number>();
  for (const p of providers) if (p.id !== null && !firstIndex.has(p.id)) firstIndex.set(p.id, p.index);
  return providers.map((p): Row => {
    const inUse = p.id !== null && firstIndex.get(p.id) === p.index;
    const cfg = p.config;
    let status: Row['status'] = 'ok';
    let reason: string | null = null;
    let duplicateOf: number | null = null;
    const unsafe = cfg !== null && p.disabled === null ? unsafeIdentifier(cfg) : null;
    if (p.disabled !== null && p.disabled.code === 'duplicate-id' && p.id !== null) {
      status = 'duplicate';
      duplicateOf = firstIndex.get(p.id) ?? null;
    } else if (p.disabled !== null) {
      status = 'disabled';
      reason = safeText(p.disabled.reason, 160);
    } else if (unsafe !== null) {
      status = 'disabled';
      reason = unsafe;
    } else if (cfg !== null && !cliCanUse(cfg)) {
      status = 'unusable';
      reason = UNUSABLE_RESPONSES_ONLY;
    }
    const name = cfg !== null ? (shown(cfg.name) || (p.id ?? '')) : (p.name ?? '(no name)');
    const keyOrigins = p.id !== null && inUse ? storedKeyOrigins(p.id).map((o) => safeText(o, 200)) : [];
    const legacy = p.id !== null && inUse && keyOrigins.length === 0 && configured.has(p.id) && held.has(p.id) ? safeText(adoptionOriginFor(p.id) ?? '', 200) : null;
    const usable = status === 'ok';
    const origin = p.id !== null && usable ? keyOriginOf(p.id) : null;
    const addresses = addressesOf(cfg);
    return {
      position: p.index,
      id: p.id,
      name,
      active: p.id !== null && inUse && p.id === active,
      status,
      reason,
      duplicateOf,
      addresses,
      storedKeyOrigins: keyOrigins,
      keyFromCodeep3: legacy,
      variables: cfg !== null && p.id !== null && status !== 'duplicate' ? variablesOf(io, p.id, cfg, origin) : [],
      builtInElsewhere: status === 'duplicate' ? null : elsewhere(p.id, addresses),
      unknownEntries: p.unknownProtocols.map((n) => safeText(n, 32)),
      config: cfg,
      raw: p.raw,
    };
  });
}

const statusText = (row: Row): string => {
  switch (row.status) {
    case 'ok': return 'ok';
    case 'disabled': return `disabled: ${row.reason}`;
    case 'unusable': return `unusable: ${row.reason}`;
    default: return `duplicate of #${row.duplicateOf}`;
  }
};
const keyText = (row: Row): string => {
  if (row.storedKeyOrigins.length > 0) return `key stored for ${row.storedKeyOrigins.join(', ')}`;
  if (row.keyFromCodeep3 !== null) return row.keyFromCodeep3 === '' ? 'a key from Codeep 3 (no address to bind it to)' : `a key from Codeep 3, bound at the first start to ${row.keyFromCodeep3}`;
  return 'no key stored';
};
const variableText = (v: Variable): string => (!v.set ? `${v.name} not set` : v.withheld !== null ? `${v.name} set, not read in this shell (${v.withheld})` : v.approved === null ? `${v.name} set` : v.approved ? `${v.name} set/approved` : `${v.name} set/NOT approved`);
const elsewhereText = (providerId: string, e: NonNullable<Row['builtInElsewhere']>): string =>
  `${providerId} here sends to ${e.origins.join(', ')}, not to the address of the built-in ${e.builtInName}${e.builtInOrigin !== null ? ` (${e.builtInOrigin})` : ''}.`;

/** A row as JSON: every string already passed safeText; object keys are fixed names, never text from the file. */
function rowJson(row: Row): Record<string, unknown> {
  return {
    position: row.position,
    id: row.id,
    name: row.name,
    active: row.active,
    status: row.status,
    reason: row.reason,
    duplicateOf: row.duplicateOf,
    addresses: row.addresses.map((a) => ({ protocol: a.protocol, address: a.address, origin: a.origin === null ? null : safeText(a.origin, 200) })),
    storedKeyOrigins: row.storedKeyOrigins,
    keyFromCodeep3: row.keyFromCodeep3,
    variables: row.variables.map((v) => ({ name: v.name, set: v.set, approved: v.approved })),
    builtInElsewhere: row.builtInElsewhere,
    unknownEntries: row.unknownEntries,
  };
}

function viewHeader(view: FileView, count: number): string {
  if (view.kind === 'missing') {
    return `No providers file yet (${shownPath(view.path)}): these are the ${count} built-in providers. The first change creates the file with them, at these positions.`;
  }
  return `${shownPath(view.path)}: ${count === 1 ? '1 provider' : `${count} providers`}${view.readOnly ? ' (written by a newer version of Codeep: read only)' : ''}`;
}

// ---------------------------------------------------------------- list, show

async function list(io: ProviderIO, path: string, args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, [], ['--json']);
  if (typeof parsed === 'string' || parsed.positional.length > 0) { io.error(typeof parsed === 'string' ? parsed : PROVIDER_USAGE); return 2; }
  const view = readView(path, io.env);
  const json = parsed.flags.has('--json');
  if (view.kind === 'unreadable') {
    if (json) io.log(JSON.stringify({ path: shownPath(path), file: 'unreadable', readOnly: false, reason: view.reason, providers: [] }, null, 2));
    io.error(`No providers are listed: Codeep cannot read ${shownPath(path)} (${view.reason}).`);
    return 1;
  }
  const rows = rowsOf(io, view, await legacyKeysHeld(view));
  if (json) {
    io.log(JSON.stringify({ path: shownPath(path), file: view.kind === 'missing' ? 'missing' : 'present', readOnly: view.readOnly, reason: null, providers: rows.map(rowJson) }, null, 2));
    return 0;
  }
  io.log(viewHeader(view, rows.length));
  for (const row of rows) {
    io.log(`#${row.position} ${row.active ? '*' : ' '} ${row.id ?? '(no valid id)'}  ${row.name}  ${statusText(row)}`);
    if (row.status === 'duplicate') continue;
    const details: string[] = [];
    if (row.addresses.length > 0) details.push(`addresses: ${row.addresses.map((a) => `${a.origin ?? a.address} (${a.protocol})`).join(', ')}`);
    if (row.id !== null) details.push(keyText(row));
    if (row.variables.length > 0) details.push(`variables: ${row.variables.map(variableText).join(', ')}`);
    if (row.unknownEntries.length > 0) details.push(`entries this version does not use: ${row.unknownEntries.join(', ')}`);
    if (details.length > 0) io.log(`      ${details.join('; ')}`);
    if (row.builtInElsewhere !== null && row.id !== null) io.log(`      note: ${elsewhereText(row.id, row.builtInElsewhere)}`);
  }
  if (rows.some((r) => r.active)) io.log('* the active provider');
  return 0;
}

const PLACEHOLDER = /\$\{([A-Z_][A-Z0-9_]*)\}/g;
/** Header names and the ${NAME} each value refers to; never a value. */
const headerNames = (headers: { readonly [name: string]: string } | undefined): Array<{ name: string; placeholders: string[] }> =>
  Object.keys(headers ?? {}).map((name) => ({ name: safeText(name, 64), placeholders: [...String((headers as Record<string, string>)[name]).matchAll(PLACEHOLDER)].map((m) => m[1]) }));
const bodyKeys = (config: ProviderConfig): string[] => Object.keys(config.request.body ?? {}).map((k) => safeText(k, 64));

/** The facts of one entry of a provider, for `show` and the import preview. */
function entryFacts(config: ProviderConfig, entry: ProtocolEntry): Record<string, unknown> {
  const chat = config.protocols.find((e) => e.protocol === 'openai-chat');
  return {
    protocol: entry.protocol,
    address: safeText(entry.baseUrl, 200),
    origin: originOf(entry.baseUrl),
    auth: effectiveAuth(entry, config.kind),
    nativeTools: entry.nativeTools !== false,
    headers: headerNames(entry.headers),
    // SCHEMA 5 step 4 (3.5a): a Responses entry is used only at the origin of the chat entry
    notUsed: entry.protocol === 'openai-responses' && chat !== undefined && !sameOrigin(entry.baseUrl, chat.baseUrl),
    plainHttp: isPlainHttp(entry.baseUrl),
  };
}

async function show(io: ProviderIO, path: string, args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, [], ['--json']);
  if (typeof parsed === 'string' || parsed.positional.length !== 1) { io.error(typeof parsed === 'string' ? parsed : PROVIDER_USAGE); return 2; }
  const providerId = parsed.positional[0];
  if (!ID_SHAPE.test(providerId)) { io.error(BAD_ID); return 1; }
  const view = readView(path, io.env);
  if (view.kind === 'unreadable') { io.error(`Codeep cannot read ${shownPath(path)} (${view.reason}).`); return 1; }
  const rows = rowsOf(io, view, await legacyKeysHeld(view, providerId));
  const row = rows.find((r) => r.id === providerId && r.status !== 'duplicate');
  if (row === undefined) { io.error(`${providerId} is not in ${view.kind === 'missing' ? 'the built-in providers' : shownPath(path)}.`); return 1; }
  const duplicates = rows.filter((r) => r.id === providerId && r.status === 'duplicate').map((r) => r.position);
  const cfg = row.config;
  const entries = cfg === null ? [] : cfg.protocols.map((e) => entryFacts(cfg, e));
  const origins = [...new Set(row.addresses.map((a) => a.origin).filter((o): o is string => o !== null))];
  // O5: the exact command for EVERY variable that is not approved for an address of the provider (set in this environment or not; review C-CV5)
  const approvals = cfg === null ? [] : cfg.envKey.flatMap((name) => origins.filter((o) => !isEnvApproved(providerId, o, name)).map((o) => approveCommand(providerId, o, name)));
  const facts = {
    ...rowJson(row),
    file: view.kind === 'missing' ? 'missing' : 'present',
    path: shownPath(path),
    kind: cfg?.kind ?? null,
    flatFee: cfg?.flatFee ?? null,
    // identityModelFor keeps U+200C / U+200D (for prompt text); a terminal and --json get safeText at the model length (review F-1)
    defaultModel: cfg?.defaultModel !== undefined ? safeText(identityModelFor(cfg.defaultModel), IDENTITY_MODEL_MAX) : null,
    models: cfg?.models.list.length ?? 0,
    modelsEndpoint: cfg !== null && cfg.models.endpoint !== null,
    entries,
    requestHeaders: cfg === null ? [] : headerNames(cfg.request.headers),
    requestBodyKeys: cfg === null ? [] : bodyKeys(cfg),
    approveCommands: approvals,
    duplicates,
  };
  if (parsed.flags.has('--json')) { io.log(JSON.stringify(facts, null, 2)); return 0; }
  const where = view.kind === 'missing' ? 'built-in, no providers file yet' : `#${row.position} in ${shownPath(path)}`;
  io.log(`${providerId}  (${where}${row.active ? ', the active provider' : ''})`);
  io.log(`  name: ${row.name}`);
  io.log(`  status: ${statusText(row)}`);
  if (cfg !== null) {
    io.log(`  kind: ${cfg.kind}; flat fee: ${cfg.flatFee ? 'yes' : 'no'}`);
    io.log(`  default model: ${facts.defaultModel ?? '(none)'}; models listed: ${facts.models}${facts.modelsEndpoint ? '; more from the provider\'s model list' : ''}`);
    for (const e of entries) {
      io.log(`  entry ${e.protocol}: ${e.address}  (auth ${e.auth}, native tools ${e.nativeTools ? 'on' : 'off'})`);
      const headers = e.headers as Array<{ name: string; placeholders: string[] }>;
      if (headers.length > 0) io.log(`    headers: ${headers.map((h) => (h.placeholders.length > 0 ? `${h.name} (${h.placeholders.map((p) => `\${${p}}`).join(', ')})` : h.name)).join(', ')}`);
      if (e.notUsed) io.log('    not used: a Responses entry at another address than the chat entry is never used by Codeep.');
      if (e.plainHttp) io.log(`    warning: ${e.address} is http:// and not on this computer: a key sent there travels unencrypted.`);
    }
    const rh = facts.requestHeaders;
    if (rh.length > 0) io.log(`  request headers: ${rh.map((h) => (h.placeholders.length > 0 ? `${h.name} (${h.placeholders.map((p) => `\${${p}}`).join(', ')})` : h.name)).join(', ')}`);
    if (facts.requestBodyKeys.length > 0) io.log(`  request body keys: ${facts.requestBodyKeys.join(', ')}`);
  }
  io.log(`  ${keyText(row)}`);
  for (const v of row.variables) io.log(`  variable ${variableText(v)}`);
  for (const command of approvals) io.log(`  approve with: ${command}`);
  if (row.unknownEntries.length > 0) io.log(`  entries this version does not use (unknown protocol): ${row.unknownEntries.join(', ')}`);
  if (row.builtInElsewhere !== null) io.log(`  note: ${elsewhereText(providerId, row.builtInElsewhere)}`);
  for (const at of duplicates) io.log(`  also in the file: #${at}, a later duplicate of this id that is not used (remove it with: codeep provider remove ${providerId} --position ${at})`);
  return 0;
}

// ---------------------------------------------------------------- shared by the commands that write

/** y/N, or --yes; 'cannot-ask' without a terminal. */
async function consent(io: ProviderIO, yes: boolean, question: string): Promise<'yes' | 'no' | 'cannot-ask'> {
  if (yes) return 'yes';
  if (!io.panel && !io.isTTY) return 'cannot-ask';
  const answer = await io.ask(question);
  return isYes(answer) && io.interrupted?.() !== true ? 'yes' : 'no';
}

/** Why an address typed by the user cannot be written (the loader's rules for `baseUrl`, said before the dry run), or null. The address is not repeated. */
function addressProblem(address: string): string | null {
  if (address.length > 2048) return 'The address is too long.';
  if (!/^https?:\/\//.test(address)) return 'The address must start with http:// or https://.';
  if (safeText(address, 4096) !== address || /\s/.test(address)) return 'The address holds spaces, control or invisible characters.';
  if (address.includes('?') || address.includes('#')) return 'The address must not have a query (?) or a fragment (#).';
  let url: URL;
  try { url = new URL(address); } catch { return 'The address is not a URL that can be requested.'; }
  if (url.username !== '' || url.password !== '' || /^https?:\/\/[^/]*@/.test(address)) return 'The address must not hold a user name or a password.';
  if (originOf(address) === null) return 'The address has no host that can be requested.';
  return null;
}

/**
 * Key material that is ALREADY in the file (the loader's own `key-material` diagnostics under /providers/N: a key property, a literal in a credential header, also on an entry it
 * skips): a write keeps every element it does not change byte for byte, so the value stays in the file and is copied into providers.json.bak. Said before the question, so also under
 * --yes; the position and the id only, never the value (review C-CV6). `removedAt`: the element this write removes (its key leaves the file but stays in the backup until the next write).
 */
function keyMaterialLines(io: ProviderIO, view: FileView, removedAt: number | null = null): void {
  if (view.kind !== 'file') return;
  const positions = new Set<number>();
  for (const d of view.result.diagnostics) {
    if (d.code !== 'key-material') continue;
    const m = /^\/providers\/(\d+)(?:\/|$)/.exec(d.path);
    if (m !== null) positions.add(Number(m[1]));
  }
  for (const at of [...positions].sort((a, b) => a - b)) {
    const p = view.result.providers[at];
    const label = `#${at} ${p?.id ?? '(no valid id)'}`;
    io.error(at === removedAt
      ? `  ${label} holds key material (the value is not shown): it leaves the file, but providers.json.bak keeps the previous bytes, with that key, until the next change; delete providers.json.bak by hand.`
      : `  warning: ${label} holds key material (the value is not shown): this change keeps it in the file and copies it into providers.json.bak; take it out of the file by hand.`);
  }
}

/** A refusal of the library as the command says it (its messages are already safe: ids through safeText, no value from the file). */
function storeFailure(result: Extract<StoreResult, { ok: false }>): string {
  if (result.code === 'exclusive-unsupported') return `${result.message} Create the file by hand (for example with \`codeep provider list --json\` as a guide) and run the command again.`;
  return result.message;
}

/** Recheck the host immediately before the synchronous write: a run or a newer wizard can start even between promise continuations. */
function writeReviewed(io: ProviderIO, view: FileView, op: Operation, touchedIds: readonly string[], afterWrite: (result: Extract<StoreResult, { ok: true }>) => number | Promise<number>): Promise<number> {
  const change = async () => {
    if (io.panel && io.interrupted?.()) { io.error(DECLINED); return 1; }
    const result = updateProvidersFile(view.path, op, { seed: seedOf(view), expect: expectOf(view) });
    if (!result.ok) { io.error(storeFailure(result)); return 1; }
    io.panel?.onFileWritten();
    return afterWrite(result);
  };
  return io.panel ? io.panel.commit(change, touchedIds) : change();
}

/**
 * The sentence after a write, and the TUI reload hint. A write that CREATED the file did the migration's work (the file did not exist: main.ts could not write it, or the command ran
 * without main): the record and the approvals follow, exactly as after the migration (step 3.6a O2, O4, O5), and the sentence names the Codeep 3 settings it carried.
 */
function written(io: ProviderIO, view: FileView, result: Extract<StoreResult, { ok: true }>, what: string): void {
  if (result.created && view.migration !== null) {
    afterMigrationCreated(view.migration.applied, migrationDeps(view.path, io.env));
    const { parts } = appliedParts(view.migration.applied);
    io.log(`Created ${shownPath(result.path)} with the ${seedCount(view)} built-in providers${parts.length > 0 ? ` (from your Codeep 3 settings: ${parts.join(', ')})` : ''} and your change.`);
    // a refused setting of an id THIS command just changed is not said again: its "set it with ..." would name the command the user just ran (verification VC-2)
    const touched = new Set(result.touchedIds);
    const untouched = Object.fromEntries(Object.entries(view.migration.applied).filter(([id]) => !touched.has(id)));
    for (const line of appliedParts(untouched).refused) io.error(line);
  }
  io.log(what);
  if (!io.panel) io.log(RELOAD_HINT);
}

/** After a write that touched the ACTIVE provider: the providers are read again and the saved choice put right; the one sentence that says what Codeep switched to (stderr). */
async function afterActiveChange(io: ProviderIO, path: string): Promise<void> {
  if (io.panel) return;
  try {
    const reload = await reloadProviders(path, { reconcile: true });
    if (reload.switched !== null) io.error(selectionSwitchNotice(reload.switched));
  } catch {
    io.error('The providers could not be read again; the next start of Codeep reads the file.');
  }
}

/** A picker needs positions and valid ids, not raw elements, keys or environment values. */
export function readProviderWriteTargets() {
  const view = readView(defaultProvidersPath(), process.env);
  return {
    refusal: unwritable(view, {}), revision: view.sha256,
    targets: view.result.providers.flatMap(p => p.id === null ? [] : [{ id: p.id, position: p.index }]),
  };
}

// ---------------------------------------------------------------- add

function rowFor(view: FileView, providerId: string): LoadedProvider | undefined {
  return view.result.providers.find((p) => p.id === providerId);
}

async function add(io: ProviderIO, path: string, args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, ['--name', '--url', '--protocol', '--model', '--kind', '--env-key', '--template'], ['--yes'], ['--env-key']);
  if (typeof parsed === 'string') { io.error(parsed); return 2; }
  const yes = parsed.flags.has('--yes');
  const template = one(parsed, '--template');
  let element: Record<string, unknown>;
  let providerId: string;
  let triples: ApprovedTriple[] = [];
  let approvalNote: string | null = null;
  if (template !== undefined) {
    if (['--name', '--url', '--protocol', '--model', '--kind', '--env-key'].some((f) => parsed.values.has(f)) || parsed.positional.length > 1) { io.error(PROVIDER_USAGE); return 2; }
    if (!ID_SHAPE.test(template) || !DECLARATION_ORDER.includes(template)) { io.error(`--template takes the id of a built-in provider (${DECLARATION_ORDER.join(', ')}).`); return 1; }
    const fresh = templateElement(template) as Record<string, unknown> | undefined;
    if (fresh === undefined) { io.error('That built-in provider has no template.'); return 1; }
    providerId = parsed.positional[0] ?? template;
    if (!ID_SHAPE.test(providerId)) { io.error(BAD_ID); return 1; }
    element = { ...fresh, id: providerId };
    if (providerId !== template) {
      // SCHEMA 16.3: a template is approved automatically for the origin the user saw: under a NEW id that is a triple of its own (the built-in id needs none)
      const tpl = BUILT_IN_SOURCE.get(template);
      const origins = [...new Set((tpl?.protocols ?? []).map((e) => originOf(e.baseUrl)).filter((o): o is string => o !== null))];
      triples = (tpl?.envKey ?? []).flatMap((variable) => origins.map((origin) => ({ id: providerId, origin, variable })));
      if (triples.length > 0) approvalNote = `will approve (the template's variables for the template's address): ${triples.map(describeTriple).join('; ')}`;
    } else if ((BUILT_IN_SOURCE.get(template)?.envKey.length ?? 0) > 0) {
      approvalNote = 'its variables need no approval at the built-in address';
    }
  } else {
    if (parsed.positional.length !== 1) { io.error(PROVIDER_USAGE); return 2; }
    providerId = parsed.positional[0];
    if (!ID_SHAPE.test(providerId)) { io.error(BAD_ID); return 1; }
    const name = one(parsed, '--name');
    const url = one(parsed, '--url');
    if (name === undefined || url === undefined) { io.error(`add needs --name and --url (or --template).\n${PROVIDER_USAGE}`); return 2; }
    const protocol = one(parsed, '--protocol') ?? 'openai-chat';
    const kind = one(parsed, '--kind') ?? 'generic';
    const model = one(parsed, '--model');
    const envKeys = parsed.values.get('--env-key') ?? [];
    if (name.trim() === '' || [...name].length > 80 || safeText(name, 4096) !== name) { io.error('The name must be 1 to 80 characters without control or invisible characters.'); return 1; }
    const urlProblem = addressProblem(url);
    if (urlProblem !== null) { io.error(`${urlProblem} Nothing was written.`); return 1; }
    if (!(PROTOCOLS_ADD as readonly string[]).includes(protocol)) { io.error(`--protocol is one of ${PROTOCOLS_ADD.join(', ')}.`); return 1; }
    if (!(KINDS as readonly string[]).includes(kind)) { io.error(`--kind is one of ${KINDS.join(', ')}.`); return 1; }
    if (model !== undefined && (model === '' || /\s/.test(model) || safeText(model, 4096) !== model || [...model].length > 200)) { io.error('The default model must be one word without control or invisible characters.'); return 1; }
    if (!envKeys.every((v) => ENV_NAME.test(v))) { io.error('An --env-key is not the name of an environment variable (capital letters, digits and underscores).'); return 1; }
    element = { id: providerId, name, kind };
    if (envKeys.length > 0) element.envKey = [...new Set(envKeys)];
    element.protocols = [{ protocol, baseUrl: url }];
    if (model !== undefined) element.defaultModel = model;
    // O6: what the user typed, for the address the user typed, and nothing else
    const origin = originOf(url) as string;
    triples = [...new Set(envKeys)].map((variable) => ({ id: providerId, origin, variable }));
    if (triples.length > 0) approvalNote = `will approve (what you typed, for the address you typed): ${triples.map(describeTriple).join('; ')}`;
  }

  const view = readView(path, io.env);
  const blocked = unwritable(view, io.panel);
  if (blocked !== null) { io.error(blocked); return 1; }
  if (indexOfProvider(view.root, providerId) >= 0) {
    io.error(view.kind === 'missing'
      ? `${providerId} is one of the built-in providers the file starts with. Nothing was written.`
      : `${providerId} is already in ${shownPath(path)} (remove it first, or choose another id). Nothing was written.`);
    return 1;
  }
  const op: Operation = { kind: 'add', element };
  const dry = applyOperation(view.root, op);
  if (!dry.ok) { io.error(`Nothing was written: ${dry.message}.`); return 1; }
  const added = parse(dry.text, { client: 'cli' }).providers.find((p) => p.id === providerId);
  const cfg = added?.config ?? null;
  const unsafe = cfg === null ? 'it does not load' : unsafeIdentifier(cfg);
  if (unsafe !== null) { io.error(`Nothing was written: ${unsafe}.`); return 1; }
  const needed = triples.filter((t) => !autoApproved(t.id, t.origin, t.variable));
  if (needed.length > 0 && configStoreKind(config) === 'ephemeral') {
    io.error('Nothing was written: this session cannot save settings (the configuration folder is not writable), so the approval of the variables has nowhere to be kept.');
    return 1;
  }

  io.error(`Add to ${view.kind === 'missing' ? `${shownPath(path)} (it does not exist yet)` : shownPath(path)}:`);
  io.error(`  id: ${providerId}`);
  io.error(`  name: ${shown((cfg as ProviderConfig).name)}`);
  io.error(`  kind: ${(cfg as ProviderConfig).kind}`);
  for (const e of (cfg as ProviderConfig).protocols) io.error(`  address (${e.protocol}): ${previewAddress(io, e.baseUrl)}`);
  if ((cfg as ProviderConfig).defaultModel !== undefined) io.error(`  default model: ${safeText(identityModelFor((cfg as ProviderConfig).defaultModel), IDENTITY_MODEL_MAX)}`);
  if ((cfg as ProviderConfig).envKey.length > 0) io.error(`  variables: ${(cfg as ProviderConfig).envKey.join(', ')}`);
  if (approvalNote !== null) io.error(`  ${approvalNote}`);
  for (const e of (cfg as ProviderConfig).protocols) if (isPlainHttp(e.baseUrl)) io.error(`  warning: ${previewAddress(io, e.baseUrl)} is http:// and not on this computer: a key sent there travels unencrypted.`);
  for (const w of dry.warnings) if (w.code !== 'insecure-url') io.error(`  note: ${safeText(w.message, 200)}`);
  const foreign = elsewhere(providerId, addressesOf(cfg));
  if (foreign !== null) io.error(`  note: ${elsewhereText(providerId, foreign)}`);
  if (view.kind === 'missing') io.error(`  ${shownPath(path)} is created with the ${seedCount(view)} built-in providers and this one.`);
  keyMaterialLines(io, view);

  const answer = await consent(io, yes, `Add ${providerId}? [y/N] `);
  if (answer === 'cannot-ask') { io.error(NEEDS_YES); return 1; }
  if (answer === 'no') { io.error(DECLINED); return 1; }
  return writeReviewed(io, view, op, dry.touchedIds, result => {
    written(io, view, result, `Added ${providerId} to ${shownPath(result.path)}.`);
    // approvals only now: a write that failed leaves no stray triple
    let code = 0;
    for (const triple of needed) {
      try {
        approveEnvKey(triple);
        io.log(`Approved: ${describeTriple(triple)}`);
      } catch (error) {
        io.error(`The provider was added, but ${describeTriple(triple)} was not approved: ${error instanceof Error ? safeText(error.message, 200) : 'the approval could not be saved'}.`);
        code = 1;
      }
    }
    if ((cfg as ProviderConfig).protocols.some((e) => effectiveAuth(e, (cfg as ProviderConfig).kind) !== 'none')) io.log('Store its key with /login.');
    return code;
  });
}

// ---------------------------------------------------------------- remove

/** The first provider of a parse that Codeep could switch to (the registry's rule: in file order, loaded, not unsafe, usable by the CLI), or null. */
function firstUsable(text: string): string | null {
  for (const p of parse(text, { client: 'cli' }).providers) {
    if (p.disabled === null && p.config !== null && unsafeIdentifier(p.config) === null && cliCanUse(p.config)) return p.config.id;
  }
  return null;
}

async function remove(io: ProviderIO, path: string, args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, ['--position'], ['--yes']);
  if (typeof parsed === 'string') { io.error(parsed); return 2; }
  if (parsed.positional.length !== 1) { io.error(PROVIDER_USAGE); return 2; }
  const providerId = parsed.positional[0];
  if (!ID_SHAPE.test(providerId)) { io.error(BAD_ID); return 1; }
  const positionText = one(parsed, '--position');
  if (positionText !== undefined && !/^\d{1,3}$/.test(positionText)) { io.error('--position takes the number shown by codeep provider list (#N).'); return 1; }
  const position = positionText === undefined ? null : Number(positionText);
  const view = readView(path, io.env);
  const blocked = unwritable(view, io.panel);
  if (blocked !== null) { io.error(blocked); return 1; }
  const at = position ?? indexOfProvider(view.root, providerId);
  const target = view.result.providers[at];
  if (at < 0 || target === undefined || target.id !== providerId) {
    io.error(position === null
      ? `${providerId} is not in ${view.kind === 'missing' ? 'the built-in providers' : shownPath(path)}.`
      : `The provider at #${position} is not ${providerId}; the file may have changed: list the providers again.`);
    return 1;
  }
  const op: Operation = position === null ? { kind: 'remove', id: providerId } : { kind: 'remove-at', index: at, id: providerId };
  const dry = applyOperation(view.root, op);
  if (!dry.ok) {
    const later = view.result.providers.filter((p) => p.id === providerId && p.index > at).map((p) => p.index);
    const hint = dry.code === 'neighbour-changed' && later.length > 0 ? ` A later provider with the same id would take its place: remove that one first (codeep provider remove ${providerId} --position ${later[later.length - 1]}).` : '';
    io.error(`Nothing was written: ${dry.message}.${hint}`);
    return 1;
  }
  const inUse = indexOfProvider(view.root, providerId) === at;
  const isActive = inUse && config.get('provider') === providerId;
  const remaining = (dry.root.providers as unknown[]).length;
  io.error(`Remove from ${view.kind === 'missing' ? `${shownPath(path)} (it does not exist yet; it is created with the other built-in providers)` : shownPath(path)}:`);
  io.error(`  #${at} ${providerId}  ${target.config !== null ? shown(target.config.name) : (target.name ?? '')}${inUse ? '' : '  (a later duplicate that is not used)'}`);
  const addresses = addressesOf(target.config, io.panel ? Infinity : 200);
  if (addresses.length > 0) io.error(`  addresses: ${addresses.map((a) => `${a.address} (${a.protocol})`).join(', ')}`);
  io.error('  Its stored keys and approvals stay: remove a key with /logout, an approval with codeep keys revoke.');
  if (isActive) {
    const next = firstUsable(dry.text);
    io.error(next !== null ? `  ${providerId} is the active provider: Codeep will switch to ${next}.` : `  ${providerId} is the active provider, and no other provider can be used: Codeep will have none.`);
  }
  if (remaining === 0) io.error('  warning: this removes the last provider. Codeep will have no provider to use until you add one.');
  keyMaterialLines(io, view, at);
  const answer = await consent(io, parsed.flags.has('--yes'), `Remove ${providerId}? [y/N] `);
  if (answer === 'cannot-ask') { io.error(NEEDS_YES); return 1; }
  if (answer === 'no') { io.error(DECLINED); return 1; }
  return writeReviewed(io, view, op, dry.touchedIds, async result => {
    written(io, view, result, `Removed ${providerId} (#${at}) from ${shownPath(result.path)}.`);
    if (isActive) await afterActiveChange(io, path);
    return 0;
  });
}

// ---------------------------------------------------------------- set-url

const MOVE_RESULT: Readonly<Record<string, (providerId: string, from: string, to: string) => string>> = {
  moved: (p, from, to) => `Moved the stored key of ${p} from ${from} to ${to}.`,
  'source-kept': (p, from, to) => `The stored key of ${p} is now stored for ${to}, but its record for ${from} could not be removed (it may still be there); /logout removes every key of ${p}.`,
  'not-written': (p, from, to) => `The stored key of ${p} could not be moved: it is still stored for ${from}. Store a key for ${to} with /login.`,
  'destination-taken': (p, from, to) => `A key is already stored for ${p} at ${to}; the key for ${from} was left where it is.`,
  'no-key': (p, from, to) => `No key of ${p} was found for ${from}; store one for ${to} with /login.`,
  invalid: (p, _from, to) => `The key of ${p} could not be moved; store one for ${to} with /login.`,
};

async function setUrl(io: ProviderIO, path: string, args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, ['--protocol'], ['--yes', '--move-key']);
  if (typeof parsed === 'string') { io.error(parsed); return 2; }
  if (parsed.positional.length !== 2) { io.error(PROVIDER_USAGE); return 2; }
  const [providerId, url] = parsed.positional;
  if (!ID_SHAPE.test(providerId)) { io.error(BAD_ID); return 1; }
  const urlProblem = addressProblem(url);
  if (urlProblem !== null) { io.error(`${urlProblem} Nothing was written.`); return 1; }
  const protocolArg = one(parsed, '--protocol');
  const view = readView(path, io.env);
  const blocked = unwritable(view, io.panel);
  if (blocked !== null) { io.error(blocked); return 1; }
  const target = rowFor(view, providerId);
  if (target === undefined) { io.error(`${providerId} is not in ${view.kind === 'missing' ? 'the built-in providers' : shownPath(path)}.`); return 1; }
  // disabled by the loader, or by the identifier rule of this client (unsafeIdentifier: the start notice calls it disabled too; review C-CV4)
  const unsafeHere = target.config !== null ? unsafeIdentifier(target.config) : null;
  if (target.disabled !== null || target.config === null || unsafeHere !== null) {
    io.error(`Nothing was written: ${providerId} is disabled in ${shownPath(path)} (${safeText(target.disabled?.reason ?? unsafeHere ?? 'it does not load', 160)}); fix the file first.`);
    return 1;
  }
  const cfg = target.config;
  const rawEntries: unknown[] = (target.raw as { protocols: unknown[] }).protocols;
  if (protocolArg === undefined && rawEntries.length > 1) {
    io.error(`${providerId} has more than one protocol entry: say which with --protocol (${cfg.protocols.map((e) => e.protocol).join(', ')}).`);
    return 2;
  }
  const entry = protocolArg === undefined ? cfg.protocols[0] : cfg.protocols.find((e) => e.protocol === protocolArg);
  if (entry === undefined) { io.error(`${providerId} has no entry for that protocol (${cfg.protocols.map((e) => e.protocol).join(', ')}).`); return 1; }
  const protocolIndex = rawProtocolIndex(target.raw, entry.protocol);
  if (protocolIndex === null) { io.error(`Nothing was written: the ${entry.protocol} entry of ${providerId} cannot be found in the file.`); return 1; }
  if (normalizeBaseUrl(url, entry.protocol) === entry.baseUrl) { io.error(`Nothing to change: the ${entry.protocol} entry of ${providerId} already has that address.`); return 1; }
  const op: Operation = { kind: 'set-base-url', id: providerId, protocolIndex, url };
  const dry = applyOperation(view.root, op);
  if (!dry.ok) { io.error(`Nothing was written: ${dry.message}.`); return 1; }
  const after = parse(dry.text, { client: 'cli' }).providers.find((p) => p.id === providerId);
  if (after?.config == null || unsafeIdentifier(after.config) !== null) { io.error('Nothing was written: the provider would not load with that address.'); return 1; }

  const from = originOf(entry.baseUrl);
  const to = originOf(url) as string;
  const yes = parsed.flags.has('--yes');
  const moveFlag = parsed.flags.has('--move-key');
  // O12: the source is chosen (main), THEN the keys are loaded (adoption of a 3.x record included), and only then the records are looked at
  let offer = false;
  let keyLine: string | null = null;
  if (from !== null && from !== to) {
    // Startup loaded the TUI's slot index. Loading again here would adopt/migrate legacy keys before consent.
    if (!io.panel) await loadAllApiKeys();
    const stored = storedKeyOrigins(providerId);
    const otherEntryUsesOld = cfg.protocols.some((e) => e !== entry && originOf(e.baseUrl) === from);
    if (stored.includes(from) && rawEntries.length !== cfg.protocols.length) keyLine = `The key stored for ${from} stays there: this file retains an entry whose use of the key cannot be verified.`;
    else if (stored.includes(from) && !otherEntryUsesOld && !stored.includes(to)) offer = true;
    else if (stored.includes(from) && otherEntryUsesOld) keyLine = `The key stored for ${from} stays there: another entry of ${providerId} still uses that address.`;
    else if (stored.includes(from) && stored.includes(to)) keyLine = `A key is already stored for ${to}; the key for ${from} stays where it is.`;
    else if (moveFlag) keyLine = `No key of ${providerId} is stored for ${from}: there is nothing to move.`;
  }
  const isActive = config.get('provider') === providerId;
  io.error(`Change the address of ${providerId} (#${target.index}, entry ${entry.protocol}) in ${view.kind === 'missing' ? `${shownPath(path)} (it does not exist yet; it is created with the built-in providers)` : shownPath(path)}:`);
  io.error(`  from ${previewAddress(io, entry.baseUrl)}`);
  io.error(`  to   ${previewAddress(io, url)}`);
  if (from !== to && cfg.envKey.length > 0) io.error(`  Approvals of ${cfg.envKey.join(', ')} belong to an address: those for ${from ?? 'the old address'} do not follow, ${to} needs its own.`);
  if (isPlainHttp(url)) io.error(`  warning: ${previewAddress(io, url)} is http:// and not on this computer: a key sent there travels unencrypted.`);
  if (offer) io.error(moveFlag ? `  The stored key of ${providerId} is moved from ${from} to ${to} (--move-key).` : `  A key of ${providerId} is stored for ${from}. It is NOT moved unless you say so (--yes alone never moves it).`);
  if (keyLine !== null) io.error(`  ${keyLine}`);
  keyMaterialLines(io, view);
  const answer = await consent(io, yes, `Change the address of ${providerId}? [y/N] `);
  if (answer === 'cannot-ask') { io.error(NEEDS_YES); return 1; }
  if (answer === 'no') { io.error(DECLINED); return 1; }
  // the key: only --move-key, or a "y" to this very question; --yes alone never moves it, and a script without a terminal is not asked
  let move = false;
  if (offer) {
    if (moveFlag) move = true;
    else if (!yes && (io.panel || io.isTTY)) {
      move = isYes(await io.ask(`Move the stored key of ${providerId} from ${from} to ${to}? [y/N] `, 'keep-key'));
      if (io.interrupted?.() === true) { io.error(DECLINED); return 1; } // Ctrl-C at the key question stops the command: the file is not written either (review B-1)
    }
  }
  return writeReviewed(io, view, op, dry.touchedIds, async result => {
    written(io, view, result, `Changed the address of ${providerId} (${entry.protocol}) to ${previewAddress(io, url)} in ${shownPath(result.path)}.`);
    let code = 0;
    // the key moves only after the file has the new address: a failed write never leaves a key at an address the file does not have
    if (offer && from !== null) {
      if (move) {
        const moved = await (io.panel?.moveKey ?? moveApiKeySlot)(providerId, from, to);
        (moved.status === 'moved' ? io.log : io.error)(MOVE_RESULT[moved.status](providerId, from, to));
        if (moved.status !== 'moved') code = 1;
      } else {
        io.log(`The stored key of ${providerId} stays at ${from}. Move it with codeep provider set-url ... --move-key next time, or store one for ${to} with /login.`);
      }
    }
    for (const name of cfg.envKey) {
      if (!isSet(io.env, name)) continue;
      // an approval would not make this shell read it (verification VB-5): say why instead
      const withheld = withheldEnvReason(name, to, io.env);
      if (withheld !== null) io.log(`${name} is set, but this shell does not read it for the new address (${withheld}).`);
      else if (!isEnvApproved(providerId, to, name)) io.log(`${name} is set: approve it for the new address with: ${approveCommand(providerId, to, name)}`);
    }
    if (isActive) await afterActiveChange(io, path);
    return code;
  });
}

// ---------------------------------------------------------------- import

const KEY_MATERIAL = new Set(['apiKey', 'key', 'token', 'secret']);

/** Whether a key-material property name (SCHEMA 1 "Secrets") is ANYWHERE in the element: the loader looks at the provider, its entries and `request`; an import copies the whole raw element. */
function holdsKeyMaterial(value: unknown, depth = 0): boolean {
  // as deep as the writer accepts (store.ts MAX_JSON_DEPTH 256; a deeper element is refused there as too-deep): no key below the scan (review A-7)
  if (depth > 257 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => holdsKeyMaterial(item, depth + 1));
  for (const name of Object.keys(value)) {
    if (KEY_MATERIAL.has(name)) return true;
    if (holdsKeyMaterial((value as Record<string, unknown>)[name], depth + 1)) return true;
  }
  return false;
}

interface Verdict {
  readonly loaded: LoadedProvider;
  readonly label: string;
  readonly rejected: string | null;
}

/** The verdict on every provider of the imported file, before any question (O7). */
function verdicts(source: ParseResult, view: FileView): Verdict[] {
  const errorsAt = (index: number): boolean => source.diagnostics.some((d) => d.level === 'error' && (d.path === `/providers/${index}` || d.path.startsWith(`/providers/${index}/`)));
  let room = 100 - (view.root.providers as unknown[]).length;
  return source.providers.map((p) => {
    const label = p.id !== null ? p.id : `#${p.index}`;
    const reject = (why: string): Verdict => ({ loaded: p, label, rejected: why });
    if (p.disabled !== null) return reject(p.disabled.code === 'duplicate-id' ? 'its id is already used earlier in the imported file' : `it does not load: ${safeText(p.disabled.reason, 160)}`);
    if (holdsKeyMaterial(p.raw)) return reject('it holds key material (a property apiKey, key, token or secret); keys never go into providers.json');
    if (errorsAt(p.index)) return reject(`it has an error: ${safeText(source.diagnostics.find((d) => d.level === 'error' && (d.path === `/providers/${p.index}` || d.path.startsWith(`/providers/${p.index}/`)))?.message ?? '', 160)}`);
    if (p.config === null || p.id === null) return reject('it does not load');
    // an entry this version cannot check or show (unknown protocol) would be written unseen: an import writes only what it can check and show (review A-2)
    if (p.unknownProtocols.length > 0) return reject(`it has a protocol entry this version of Codeep does not know (${p.unknownProtocols.map((n) => safeText(n, 32)).join(', ')}); an import writes only what this version can check and show`);
    const unsafe = unsafeIdentifier(p.config);
    if (unsafe !== null) return reject(unsafe);
    if (indexOfProvider(view.root, p.id) >= 0) return reject(view.kind === 'missing' ? 'a built-in provider has this id (an import never replaces a provider; remove it first)' : `it is already in the file (an import never replaces a provider; remove it first)`);
    const alone = applyOperation(view.root, { kind: 'add', element: p.raw });
    if (!alone.ok) return reject(alone.message);
    if (room <= 0) return reject('the file would hold more than 100 providers');
    room--;
    return { loaded: p, label, rejected: null };
  });
}

function previewCandidate(io: ProviderIO, v: Verdict): void {
  const cfg = v.loaded.config as ProviderConfig;
  const providerId = cfg.id;
  io.error(`#${v.loaded.index} ${providerId}  ${shown(cfg.name)}  candidate`);
  io.error(`    kind: ${cfg.kind}`);
  for (const e of cfg.protocols) io.error(`    address (${e.protocol}): ${previewAddress(io, e.baseUrl)}  [origin ${originOf(e.baseUrl) ?? 'none'}]`);
  const origins = [...new Set(cfg.protocols.map((e) => originOf(e.baseUrl)).filter((o): o is string => o !== null))];
  for (const name of cfg.envKey) {
    const states = origins.map((o) => `${isEnvApproved(providerId, o, name) ? 'approved' : 'NOT approved'} for ${o}`);
    io.error(`    variable ${name}: ${isSet(io.env, name) ? 'set' : 'not set'}; ${states.join(', ') || 'no address'}`);
  }
  const placeholders = [...new Set([...cfg.protocols.flatMap((e) => headerNames(e.headers)), ...headerNames(cfg.request.headers)].flatMap((h) => h.placeholders))];
  if (placeholders.length > 0) io.error(`    header placeholders: ${placeholders.map((n) => `\${${n}}`).join(', ')}`);
  const keys = bodyKeys(cfg);
  if (keys.length > 0) io.error(`    request body keys: ${keys.join(', ')}`);
  if (!cliCanUse(cfg)) io.error(`    note: it is imported, but ${UNUSABLE_RESPONSES_ONLY}.`);
  for (const e of cfg.protocols) if (isPlainHttp(e.baseUrl)) io.error(`    warning: ${previewAddress(io, e.baseUrl)} is http:// and not on this computer: a key sent there travels unencrypted.`);
  const foreign = elsewhere(providerId, addressesOf(cfg));
  if (foreign !== null) io.error(`    note: ${elsewhereText(providerId, foreign)}`);
}

async function importFile(io: ProviderIO, path: string, args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, [], ['--yes']);
  if (typeof parsed === 'string') { io.error(parsed); return 2; }
  if (parsed.positional.length !== 1) { io.error(PROVIDER_USAGE); return 2; }
  const yes = parsed.flags.has('--yes');
  const sourceArg = parsed.positional[0];
  let source: ParseResult;
  if (sourceArg === '-') {
    if (!yes) { io.error('Nothing was read: `codeep provider import -` takes the file from stdin, so it cannot ask; it needs --yes.'); return 1; }
    if (!io.readStdin) { io.error('Nothing was imported: stdin is unavailable.'); return 1; }
    const input = await io.readStdin(MAX_FILE_BYTES);
    if (input.failed) { io.error('Nothing was imported: stdin could not be read.'); return 1; }
    if (input.over) { io.error('Nothing was imported: the input is larger than 1 MiB.'); return 1; }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input.bytes);
    } catch {
      io.error('Nothing was imported: the input is not valid UTF-8.');
      return 1;
    }
    source = parse(text, { client: 'cli' });
  } else {
    // a stranger's file goes through the loader's own door (FIFO, device, over 1 MiB, not UTF-8, a link to nothing)
    const load = loadProvidersFile(sourceArg, { client: 'cli' });
    if (load.status === 'missing') { io.error('Nothing was imported: that file does not exist.'); return 1; }
    if (load.status === 'unreadable') { io.error(`Nothing was imported: that file cannot be read (${safeText(load.diagnostics[0]?.message ?? '', 200)}).`); return 1; }
    source = load.result;
  }
  if (!source.fileValid) {
    io.error(`Nothing was imported: it is not a providers file (${safeText(source.diagnostics.find((d) => d.level === 'error')?.message ?? '', 200)}).`);
    return 1;
  }
  if (source.readOnly) {
    io.error(`Nothing was imported: the file was written for a newer version of Codeep (schemaVersion ${Number(source.schemaVersion)}); what it means is not known to this version.`);
    return 1;
  }
  const view = readView(path, io.env);
  const blocked = unwritable(view, io.panel);
  if (blocked !== null) { io.error(blocked); return 1; }
  const all = verdicts(source, view);
  io.error(`Import into ${view.kind === 'missing' ? `${shownPath(path)} (it does not exist yet; it is created with the built-in providers)` : shownPath(path)}: ${all.length === 1 ? '1 provider' : `${all.length} providers`} in the imported file.`);
  for (const v of all) {
    if (v.rejected !== null) io.error(`#${v.loaded.index} ${v.label}  rejected: ${v.rejected}`);
    else if (!io.panel) previewCandidate(io, v);
  }
  io.error('An import approves no environment variable and stores no key.');
  keyMaterialLines(io, view);
  const candidates = all.filter((v) => v.rejected === null);
  if (candidates.length === 0) { io.error('Nothing to import.'); return 1; }
  if (!yes && !io.panel && !io.isTTY) { io.error(NEEDS_YES); return 1; }
  const accepted: Verdict[] = [];
  for (const v of candidates) {
    if (yes) { accepted.push(v); continue; }
    if (io.panel) previewCandidate(io, v);
    const answer = await io.ask(`Import ${v.label}? [y/N] `, 'skip');
    // Ctrl-C means "stop", not "no to this one": nothing is written, also not what an earlier question accepted (review B-1)
    if (io.interrupted?.() === true) { io.error(DECLINED); return 1; }
    if (isYes(answer)) accepted.push(v);
  }
  if (accepted.length === 0) { io.error(DECLINED); return 1; }
  const operations: SingleOperation[] = accepted.map((v) => ({ kind: 'add', element: v.loaded.raw }));
  const op: Operation = { kind: 'batch', operations };
  const dry = applyOperation(view.root, op);
  if (!dry.ok) { io.error(`Nothing was written: ${dry.message}.`); return 1; }
  return writeReviewed(io, view, op, dry.touchedIds, result => {
    written(io, view, result, `Imported ${accepted.map((v) => v.label).join(', ')} into ${shownPath(result.path)}.`);
    for (const v of accepted) {
      const cfg = v.loaded.config as ProviderConfig;
      const origins = [...new Set(cfg.protocols.map((e) => originOf(e.baseUrl)).filter((o): o is string => o !== null))];
      for (const name of cfg.envKey) {
        if (!isSet(io.env, name)) continue;
        for (const o of origins) if (withheldEnvReason(name, o, io.env) === null && !isEnvApproved(cfg.id, o, name)) io.log(`${name} is set but not approved for ${cfg.id} at ${o}: ${approveCommand(cfg.id, o, name)}`);
      }
    }
    if (accepted.some((v) => (v.loaded.config as ProviderConfig).protocols.some((e) => effectiveAuth(e, (v.loaded.config as ProviderConfig).kind) !== 'none'))) io.log('Store a key with /login.');
    return 0;
  });
}

// ---------------------------------------------------------------- the command

/** Runs `codeep provider ...`; resolves with the exit code (0 done, 1 refused or failed, 2 wrong usage). */
export async function runProviderCommand(args: string[], io: ProviderIO = processIO()): Promise<number> {
  const [sub, ...rest] = args;
  const path = io.file ?? defaultProvidersPath();
  try {
    if (sub === undefined || sub === 'list') return await list(io, path, rest);
    if (sub === '--help' || sub === '-h' || sub === 'help') { io.log(PROVIDER_USAGE); return 0; }
    if (sub === 'show') return await show(io, path, rest);
    if (sub === 'add') return await add(io, path, rest);
    if (sub === 'remove') return await remove(io, path, rest);
    if (sub === 'set-url') return await setUrl(io, path, rest);
    if (sub === 'import') return await importFile(io, path, rest);
    io.error(`Unknown provider command.\n${PROVIDER_USAGE}`);
    return 2;
  } finally {
    io.close?.();
  }
}
