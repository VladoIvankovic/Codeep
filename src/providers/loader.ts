/**
 * Reading providers.json (SCHEMA 1, 18, 18.1). Read only: nothing in THIS file writes
 * a file; the pure operations that change a parsed root are store.ts and the one
 * function that writes the file is storeFs.ts (step 3.5b1). `parse` is pure;
 * `loadProvidersFile` is the one function here that touches the file system.
 *
 * Order of 18.1: root checks by hand; each provider without descending into
 * `protocols`, `models.list` and `families`; then each protocol entry, model
 * entry and family; then the semantic checks. Every element of `providers`
 * becomes a LoadedProvider with its raw JSON, also a disabled one: a disabled
 * provider is kept byte for byte on every rewrite (SCHEMA 1).
 */
import * as fs from 'fs';
import * as path from 'path';
import { CLIENT_PROTOCOLS } from './protocol';
import {
  checkProviderShell,
  checkSemantics,
  MAX_PROVIDERS,
  sanitizeFamilyEntry,
  sanitizeModelEntry,
  sanitizeProtocol,
} from './validate';
import type { Indexed, Issue } from './validate';
import type {
  ClientId,
  Diagnostic,
  DiagnosticCode,
  DisabledInfo,
  FamilyEntry,
  LoadedProvider,
  ModelEntry,
  ParseResult,
  ProtocolEntry,
  ProviderConfig,
} from './types';
import { isPlainObject, jsonErrorOffset, pointer, safeText } from './util';

/** The schema version this loader understands. A larger one loads read-only (SCHEMA 1). */
export const SUPPORTED_SCHEMA_VERSION = 1;
/** SCHEMA 1: the file is at most 1 MiB. */
export const MAX_FILE_BYTES = 1024 * 1024;
/** File name inside the config directory (SCHEMA 1). */
export const PROVIDERS_FILE_NAME = 'providers.json';

export interface ParseOptions {
  /** When set, a provider none of whose protocols this client implements is listed as disabled (SCHEMA 4.2). */
  client?: ClientId;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;

/**
 * Where the file lives (SCHEMA 1): `$CODEEP_CONFIG_DIR/providers.json` when the
 * variable is set and not empty, else `<home>/.codeep/providers.json`. The
 * environment and the home directory are arguments.
 */
export function providersFilePath(env: { readonly [name: string]: string | undefined }, homeDir: string): string {
  const override = env.CODEEP_CONFIG_DIR;
  if (override) return path.join(override, PROVIDERS_FILE_NAME);
  return path.join(homeDir, '.codeep', PROVIDERS_FILE_NAME);
}

function fileError(code: DiagnosticCode, message: string): ParseResult {
  return {
    providers: [],
    diagnostics: [{ level: 'error', path: '', message, code }],
    readOnly: false,
    fileValid: false,
    schemaVersion: null,
    root: null,
  };
}

/**
 * "invalid JSON at line L, column C". The position comes from our own scanner,
 * never from the text of V8's error: that text quotes the source, and the source
 * of a providers.json that failed to parse may hold a key someone pasted.
 */
function describeJsonError(text: string, error: unknown): string {
  let position = jsonErrorOffset(text);
  if (position === null) {
    const match = /position (\d+)/.exec(error instanceof Error ? error.message : '');
    position = match ? Math.min(Number(match[1]), text.length) : null;
  }
  if (position === null) return 'invalid JSON';
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < position; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return `invalid JSON at line ${line}, column ${position - lineStart + 1}`;
}

function listLabel(index: number, id: string | null): string {
  return id !== null ? `provider "${id}"` : `provider #${index}`;
}

function protocolNeed(names: readonly string[]): string {
  return `needs protocol ${names.map((n) => safeText(n, 40)).join(', ')}, which this client does not implement`;
}

/**
 * Parses and validates the text of providers.json. Never throws.
 *
 * - invalid JSON, a root that is not an object, a bad `schemaVersion`, `providers`
 *   not an array or over 100 entries, or a file over 1 MiB: no providers, an error;
 * - `schemaVersion` above 1: loaded best effort as v1, `readOnly` is true, a warning;
 * - otherwise each provider is loaded or disabled by the table of SCHEMA 18.
 */
export function parse(text: string, options: ParseOptions = {}): ParseResult {
  if (typeof text !== 'string') return fileError('invalid-json', 'the file content is not text');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
    return fileError('file-too-large', 'the file is larger than 1 MiB; no providers loaded');
  }
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let root: unknown;
  try {
    root = JSON.parse(source);
  } catch (error) {
    return fileError('invalid-json', `${describeJsonError(source, error)}; no providers loaded`);
  }
  if (!isPlainObject(root)) {
    return fileError('invalid-root', 'the top level must be a JSON object with "schemaVersion" and "providers"; no providers loaded');
  }
  const version = root.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    const result = fileError('invalid-schema-version', '"schemaVersion" must be an integer of at least 1; no providers loaded');
    return { ...result, root };
  }
  if (!Array.isArray(root.providers)) {
    return { ...fileError('invalid-providers', '"providers" must be an array; no providers loaded'), schemaVersion: version, root };
  }
  if (root.providers.length > MAX_PROVIDERS) {
    return {
      ...fileError('too-many-providers', `"providers" has more than ${MAX_PROVIDERS} entries; no providers loaded`),
      schemaVersion: version,
      root,
    };
  }

  const diagnostics: Diagnostic[] = [];
  const readOnly = version > SUPPORTED_SCHEMA_VERSION;
  if (readOnly) {
    diagnostics.push({
      level: 'warning',
      path: pointer('schemaVersion'),
      message: `schemaVersion ${version} is newer than this client supports (${SUPPORTED_SCHEMA_VERSION}); loaded best effort and the file will not be modified`,
      code: 'schema-version-newer',
    });
  }
  const seenIds = new Map<string, number>();
  const providers = root.providers.map((element, index) =>
    loadProvider(element, index, seenIds, diagnostics, options),
  );
  return { providers, diagnostics, readOnly, fileValid: true, schemaVersion: version, root };
}

function loadProvider(
  element: unknown,
  index: number,
  /** Provider id to the file index of the first provider that carries it (valid or not). */
  seenIds: Map<string, number>,
  diagnostics: Diagnostic[],
  options: ParseOptions,
): LoadedProvider {
  const at = pointer('providers', index);
  const rawObject = isPlainObject(element) ? element : null;
  const id = rawObject && typeof rawObject.id === 'string' && ID_PATTERN.test(rawObject.id) ? rawObject.id : null;
  const name = rawObject && typeof rawObject.name === 'string' ? safeText(rawObject.name, 80) : null;
  const label = listLabel(index, id);
  const sink: Issue[] = [];
  const flush = (): void => {
    for (const { schema: _schema, ...diagnostic } of sink) {
      diagnostics.push({ ...diagnostic, message: `${label}: ${diagnostic.message}` });
    }
  };
  const disabled = (info: DisabledInfo, config: ProviderConfig | null, unknownProtocols: readonly string[] = []): LoadedProvider => {
    flush();
    return { index, id, name, raw: element, config, disabled: info, unknownProtocols };
  };

  if (!rawObject) {
    sink.push({ level: 'error', path: at, code: 'invalid-provider', message: 'a provider must be an object', schema: true });
    return disabled({ reason: 'not an object', code: 'invalid-provider' }, null);
  }
  const shell = checkProviderShell(rawObject, at, sink);
  if (!shell) {
    const first = sink.find((i) => i.level === 'error');
    // The id of a provider that failed elsewhere still counts for duplicates (SCHEMA 2: unique in the file).
    if (id !== null && !seenIds.has(id)) seenIds.set(id, index);
    return disabled({ reason: first ? first.message : 'invalid provider', code: first ? first.code : 'invalid-field' }, null);
  }
  const first = seenIds.get(shell.id);
  if (first !== undefined) {
    // The earlier provider may itself be disabled, so the message does not say that it is the one in use.
    sink.push({ level: 'error', path: at + pointer('id'), code: 'duplicate-id', message: `duplicate provider id "${shell.id}": provider #${first} earlier in the file has this id; this one is disabled`, schema: false });
    return disabled({ reason: 'duplicate id', code: 'duplicate-id' }, null);
  }
  seenIds.set(shell.id, index);

  // protocol entries (18.1 step 3)
  const protocols: ProtocolEntry[] = [];
  const unknownProtocols: string[] = [];
  const seenProtocols = new Set<string>();
  shell.protocols.forEach((raw, j) => {
    const entryPath = at + pointer('protocols', j);
    const { entry, unknownName } = sanitizeProtocol(raw, entryPath, sink, shell.envKey);
    if (unknownName !== null) unknownProtocols.push(unknownName);
    if (!entry) return;
    if (seenProtocols.has(entry.protocol)) {
      sink.push({ level: 'error', path: entryPath + pointer('protocol'), code: 'duplicate-protocol', message: `protocol "${entry.protocol}" is listed twice; the later entry is skipped`, schema: false });
      return;
    }
    seenProtocols.add(entry.protocol);
    protocols.push(entry);
  });

  // model entries: invalid ones ignored, then duplicates (18, "Model list")
  const models: Array<Indexed<ModelEntry>> = [];
  const taken = new Set<string>();
  shell.modelList.forEach((raw, j) => {
    const entryPath = at + pointer('models', 'list', j);
    const entry = sanitizeModelEntry(raw, entryPath, sink);
    if (!entry) return;
    const names = [entry.id, ...(entry.aliases ?? [])];
    const clash = names.find((n) => taken.has(n));
    if (clash !== undefined) {
      sink.push({
        level: 'warning',
        path: entryPath + pointer(clash === entry.id ? 'id' : 'aliases'),
        code: 'duplicate-model',
        message: clash === entry.id
          ? 'duplicate model id; the later entry is ignored'
          : 'an alias equals the id or alias of an earlier entry; the later entry is ignored',
        schema: false,
      });
      return;
    }
    for (const n of names) taken.add(n);
    models.push({ value: entry, index: j });
  });
  const families: Array<Indexed<FamilyEntry>> = [];
  shell.families.forEach((raw, j) => {
    const entry = sanitizeFamilyEntry(raw, at + pointer('families', j), sink);
    if (entry) families.push({ value: entry, index: j });
  });
  checkSemantics(
    { path: at, models, families, defaultModel: shell.defaultModel, hasEndpoint: shell.endpoint !== null },
    sink,
  );

  const config: ProviderConfig = {
    id: shell.id,
    name: shell.name,
    kind: shell.kind,
    envKey: shell.envKey,
    flatFee: shell.flatFee,
    protocols,
    quirks: shell.quirks,
    models: { list: models.map((m) => m.value), endpoint: shell.endpoint },
    families: families.map((f) => f.value),
    request: shell.request,
  };
  if (shell.description !== undefined) config.description = shell.description;
  if (shell.hint !== undefined) config.hint = shell.hint;
  if (shell.keyUrl !== undefined) config.keyUrl = shell.keyUrl;
  if (shell.defaultModel !== undefined) config.defaultModel = shell.defaultModel;

  if (protocols.length === 0) {
    const reason = unknownProtocols.length > 0 ? protocolNeed(unknownProtocols) : 'no valid protocol entry';
    sink.push({ level: 'error', path: at + pointer('protocols'), code: 'no-usable-protocol', message: `${reason}; the provider is listed but disabled`, schema: false });
    return disabled({ reason, code: 'no-usable-protocol' }, config, unknownProtocols);
  }
  if (options.client) {
    const known = CLIENT_PROTOCOLS[options.client] ?? [];
    if (!protocols.some((p) => known.includes(p.protocol))) {
      const reason = protocolNeed(protocols.map((p) => p.protocol));
      sink.push({ level: 'warning', path: at + pointer('protocols'), code: 'protocol-not-implemented', message: `${reason}; the provider is listed but disabled`, schema: false });
      return disabled({ reason, code: 'protocol-not-implemented' }, config, unknownProtocols);
    }
  }
  flush();
  return { index, id, name, raw: element, config, disabled: null, unknownProtocols };
}

export type FileLoad =
  | { status: 'missing'; path: string }
  | { status: 'unreadable'; path: string; diagnostics: readonly Diagnostic[] }
  | { status: 'loaded'; path: string; result: ParseResult; stat: { mtimeMs: number; size: number } };

/**
 * Reads and parses a providers file (SCHEMA 1). `missing` is not an empty setup:
 * it means first run or migration; a symlink whose target does not exist is
 * `unreadable`, not `missing`. `stat` is what a later writer compares against
 * before it writes (mtime and size). Never throws.
 */
export function loadProvidersFile(file: string, options: ParseOptions = {}): FileLoad {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // statSync follows links. A link whose target is absent (a dotfile manager, a volume that is not mounted) is not
      // "no file": reporting it as missing would send a writer to create a file over the link (review m11).
      try {
        fs.lstatSync(file);
        return unreadable(file, 'the link points to a file that does not exist; no providers loaded');
      } catch {
        return { status: 'missing', path: file };
      }
    }
    return unreadable(file, 'the file cannot be read');
  }
  if (!stat.isFile()) return unreadable(file, 'the path is not a regular file');
  if (stat.size > MAX_FILE_BYTES) return unreadable(file, 'the file is larger than 1 MiB; no providers loaded', 'file-too-large');
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return unreadable(file, 'the file cannot be read');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return unreadable(file, 'the file is not valid UTF-8; no providers loaded', 'invalid-json');
  }
  return { status: 'loaded', path: file, result: parse(text, options), stat: { mtimeMs: stat.mtimeMs, size: stat.size } };
}

function unreadable(file: string, message: string, code: DiagnosticCode = 'invalid-json'): FileLoad {
  return { status: 'unreadable', path: file, diagnostics: [{ level: 'error', path: '', message, code }] };
}

/** The provider with this id among the loaded ones (disabled included), by exact string comparison (SCHEMA 2: ids are unique, lowercase, never compared case-insensitively). */
export function findProvider(providers: readonly LoadedProvider[], id: string): LoadedProvider | undefined {
  return providers.find((p) => p.id === id);
}

/** Sanitized configs of the usable providers only: disabled ones (SCHEMA 18, 4.2) are left out; they stay in `ParseResult.providers` with their raw JSON. */
export function enabledProviders(result: Pick<ParseResult, 'providers'>): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  for (const p of result.providers) if (p.config && !p.disabled) out.push(p.config);
  return out;
}

