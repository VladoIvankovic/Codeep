/**
 * The move of a Codeep 3.x setup to Codeep 4 (SCHEMA 1 "Missing file", 16.3, 19, 19.1).
 *
 * Codeep 4 ships no provider list: the user sets up the providers in providers.json. Only the two providers of 3.x whose address was the user's own come along: `ollama` and
 * `custom`, each only when the 3.x setup used it (it was the chosen provider, or its address setting was set), with the address 3.x really sent to:
 *
 *   customBaseUrl  (trimmed, no trailing `/`; empty = the starter's)  -> `baseUrl` of the entry of `custom`
 *   ollamaUrl      (no trailing `/`; empty = http://localhost:11434) + `/v1` -> `baseUrl` of the entry of `ollama` (3.x stored it without `/v1`; it was never trimmed)
 *
 * A value the 4.0 loader refuses is NOT written: every element goes through a dry run first, and a refused one keeps the starter's address; the outcome says `rejected` for that
 * id, and the notice names the SETTING, never its value. Every other 3.x provider is left behind on purpose: the user adds it again (the recipes on codeep.dev), and the 3.x
 * configuration and keys are left as they were.
 *
 * The runner below runs at the launches that ask the registry (main.ts), only when providers.json is MISSING. With nothing to carry it writes nothing (`empty`): the start then
 * asks for a provider. After a successful write, `afterMigrationCreated` records `migratedAddresses`, which the reading of a 3.x `custom` key uses (config/index.ts). A write that
 * fails, or a throw-away configuration, keeps the same elements for this session only (config/providerFile.ts `installUnwrittenMigration`).
 *
 * Imports: src/providers, the starters and the trust helpers. Nothing that opens the configuration store or the key store.
 */
import { applyOperation, loadProvidersFileWithDigest, safeText, updateProvidersFile } from '../providers/index';
import type { FsOps, JsonRoot, StoreFailure } from '../providers/index';
import type { ApprovedTriple } from './keyApproval';
import { originOf } from './keyOrigin';
import { installUnwrittenMigration } from './providerFile';
import { STARTER_IDS, templateElement } from './providerSeed';

/** The three providers whose address a 3.x setting decided, and that setting. */
export const MIGRATED_IDS = ['openai', 'custom', 'ollama'] as const;
export type MigratedId = (typeof MIGRATED_IDS)[number];
/** The 3.x setting of each of them (pairs, not an object keyed by provider ids: wiring/guard.ts N10). */
const SETTINGS: ReadonlyArray<readonly [MigratedId, string]> = [['openai', 'OPENAI_BASE_URL'], ['custom', 'customBaseUrl'], ['ollama', 'ollamaUrl']];
export const settingOf = (id: MigratedId): string => SETTINGS.find(([known]) => known === id)?.[1] ?? id;
/** The 3.x setting that lives in the ENVIRONMENT (per shell), with the provider whose address it moved (pairs). */
const ENV_ADDRESSES: ReadonlyArray<readonly [MigratedId, string]> = [['openai', 'OPENAI_BASE_URL']];

/**
 * The environment variable that moved the address of `id` in 3.x (OPENAI_BASE_URL for `openai`), and the key variables 3.x sent WITH it (the template's `envKey`: 3.x read
 * OPENAI_API_KEY and sent it to the address OPENAI_BASE_URL of the same shell named). Null for every other id. Read by config/index.ts `envAddressDivergence` (review B-1, A-1).
 */
export function envAddressPairing(id: string): { readonly setting: string; readonly variables: readonly string[] } | null {
  const pair = ENV_ADDRESSES.find(([known]) => known === id);
  if (pair === undefined) return null;
  return { setting: pair[1], variables: ['OPENAI_API_KEY'] };
}

/** What 3.x read, as the configuration and the environment hold it (raw: anything that is not a string counts as not set). */
export interface MigrationInputs {
  /** The environment variable `OPENAI_BASE_URL`. */
  readonly openaiBaseUrl?: unknown;
  /** The setting `customBaseUrl`. */
  readonly customBaseUrl?: unknown;
  /** The setting `ollamaUrl`. */
  readonly ollamaUrl?: unknown;
  /** The saved provider of the configuration: a 3.x setup has one (Codeep 4 starts with none). */
  readonly provider?: unknown;
}

/** The address written for an id, or `'rejected'`: the setting held a value the 4.0 loader refuses, and the id kept its template's address. */
export type AppliedAddress = string;
export const REJECTED = 'rejected';

/** What the migration changed: an entry only for an id whose address is NOT the template's (an address equal to the template's changes nothing and is not listed). */
export interface AppliedAddresses {
  readonly openai?: AppliedAddress;
  readonly custom?: AppliedAddress;
  readonly ollama?: AppliedAddress;
}

/** The record kept in the configuration (`migratedAddresses`) after the file was written: what was applied, and when. */
export interface MigratedAddresses extends AppliedAddresses {
  readonly at: string;
}

export interface MigratedElements {
  /** The raw elements of the new file (`ollama`, `custom`, only those the 3.x setup used); fresh objects on every call. */
  readonly elements: unknown[];
  readonly applied: AppliedAddresses;
}

const OLLAMA_DEFAULT = 'http://localhost:11434';
const trimmedBase = (value: unknown): string => (typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '');

/** The address 3.x's `resolveBaseUrl` gave the OpenAI-chat entry of `id`, or null when the setting changes nothing (the template's address stands). */
function wantedAddress(id: MigratedId, inputs: MigrationInputs): string | null {
  if (id === 'openai') return trimmedBase(inputs.openaiBaseUrl) || null;
  if (id === 'custom') return trimmedBase(inputs.customBaseUrl) || null;
  // ollama: never trimmed in 3.x (`(ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '') + '/v1'`)
  const configured = typeof inputs.ollamaUrl === 'string' && inputs.ollamaUrl !== '' ? inputs.ollamaUrl : OLLAMA_DEFAULT;
  return `${configured.replace(/\/+$/, '')}/v1`;
}

/** Whether the 3.x setup used `id`: it was the chosen provider, or its address setting held something other than the 3.x default. */
function usedBy(id: MigratedId, inputs: MigrationInputs): boolean {
  if (inputs.provider === id) return true;
  if (id === 'custom') return trimmedBase(inputs.customBaseUrl) !== '';
  if (id === 'ollama') return typeof inputs.ollamaUrl === 'string' && inputs.ollamaUrl.trim().replace(/\/+$/, '') !== '' && inputs.ollamaUrl.trim().replace(/\/+$/, '') !== OLLAMA_DEFAULT;
  return false;
}

/** Whether these inputs come from a Codeep 3 setup: it has a saved provider (a Codeep 4 configuration starts with none). */
export function isCodeep3Setup(inputs: MigrationInputs): boolean {
  return typeof inputs.provider === 'string' && inputs.provider !== '';
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const emptyRoot = (): JsonRoot => ({ schemaVersion: 1, providers: [] });

/** Whether the element, alone in a new file, is one the loader loads without an error and does not disable (the check every write makes: store.ts `applyOperation`). */
export function loadsAlone(element: unknown): boolean {
  return applyOperation(emptyRoot(), { kind: 'add', element }).ok;
}

/** A copy of the template of `id` with the address of its `openai-chat` entry replaced, or null when the template has no such entry. */
function withChatAddress(template: unknown, address: string): unknown {
  const copy = JSON.parse(JSON.stringify(template)) as unknown;
  if (!isObject(copy) || !Array.isArray(copy.protocols)) return null;
  const entry = copy.protocols.find((e) => isObject(e) && e.protocol === 'openai-chat');
  if (!isObject(entry)) return null;
  entry.baseUrl = address;
  return copy;
}

/** The address of the `openai-chat` entry of a raw element, or null. */
function chatAddressOf(element: unknown): string | null {
  if (!isObject(element) || !Array.isArray(element.protocols)) return null;
  const entry = element.protocols.find((e) => isObject(e) && e.protocol === 'openai-chat');
  return isObject(entry) && typeof entry.baseUrl === 'string' ? entry.baseUrl : null;
}

/**
 * The raw elements of a new providers.json for this 3.x setup, and what was applied (see the header). Pure: the inputs are the facts; nothing is read or written. Every element went
 * through the dry run; a setting whose address the loader refuses leaves its id on the template and says `rejected`.
 */
export function migratedElements(inputs: MigrationInputs = {}): MigratedElements {
  const elements: unknown[] = [];
  const applied: { -readonly [K in MigratedId]?: AppliedAddress } = {};
  for (const id of STARTER_IDS) {
    if (!usedBy(id as MigratedId, inputs)) continue;
    const template = templateElement(id);
    if (template === undefined) continue;
    let element: unknown = template;
    if ((MIGRATED_IDS as readonly string[]).includes(id)) {
      const decided = migratedAddressOf(id as MigratedId, template, inputs);
      if (decided !== null) {
        applied[id as MigratedId] = decided.applied;
        if (decided.element !== null) element = decided.element;
      }
    }
    elements.push(element);
  }
  return { elements, applied };
}

/** The decision for ONE migrated id: null when its setting changes nothing; else what is applied (an address or `'rejected'`) and, for an address, the element that carries it. */
function migratedAddressOf(id: MigratedId, template: unknown, inputs: MigrationInputs): { applied: AppliedAddress; element: unknown } | null {
  const wanted = wantedAddress(id, inputs);
  const own = chatAddressOf(template);
  if (wanted === null || own === null || wanted === own.replace(/\/+$/, '')) return null;
  const candidate = withChatAddress(template, wanted);
  // an address the loader takes but that has no origin (a control character in its path: the loader excludes only blanks, ? and #) could hold no key and could not be shown as
  // an origin: refused like any other (review I-3; SCHEMA 19.1)
  return candidate !== null && loadsAlone(candidate) && originOf(wanted) !== null ? { applied: wanted, element: candidate } : { applied: REJECTED, element: null };
}

/**
 * What the migration WOULD apply for `id` from these inputs (an address, `'rejected'`, or undefined: the template's), by the same rule as `migratedElements`, without building the
 * other 23 elements. The adoption of a 3.x key when there is no record reads this over the live settings (config/index.ts `adoptionOverrides`).
 */
export function wouldApply(id: MigratedId, inputs: MigrationInputs = {}): AppliedAddress | undefined {
  const template = templateElement(id);
  if (template === undefined) return undefined;
  return migratedAddressOf(id, template, inputs)?.applied;
}

/** Whether a value read from the configuration is a record of a migration (`migratedAddresses`): an object with `at`; its address fields are checked where they are read. */
export function isMigratedAddresses(value: unknown): value is MigratedAddresses {
  return isObject(value) && typeof value.at === 'string';
}

/** The address the record gives `id` for adoption: a string, `'rejected'`, or undefined (the template's). Anything else in the field reads as undefined. */
export function recordedAddress(record: MigratedAddresses, id: MigratedId): string | undefined {
  const value = (record as unknown as Record<string, unknown>)[id];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

// ---------------------------------------------------------------- the record of THIS session (a write that failed)

let sessionRecord: MigratedAddresses | null = null;

/** The record of a migration that could not be written (this session only), or null. config/index.ts reads it before the configuration's. */
export function sessionMigrationRecord(): MigratedAddresses | null {
  return sessionRecord;
}

/** Forgets the session record (tests; a later launch starts without one anyway). */
export function clearSessionMigrationRecord(): void {
  sessionRecord = null;
}

// ---------------------------------------------------------------- the notices (proposals: the owner's Q1)

const ARROW = '\u2192';
const shownPath = (path: string): string => safeText(path, 300);
const shownOrigin = (address: string): string => safeText(originOf(address) ?? address, 200);

/** One part per applied setting ("OPENAI_BASE_URL -> openai (<origin>)"), and one sentence per refused one. Never the value of a refused setting. */
export function appliedParts(applied: AppliedAddresses): { parts: string[]; refused: string[] } {
  const parts: string[] = [];
  const refused: string[] = [];
  for (const id of MIGRATED_IDS) {
    const value = applied[id];
    if (value === undefined) continue;
    if (value === REJECTED) {
      const template = templateElement(id);
      const keeps = chatAddressOf(template) ?? '';
      // the migration only ever moves the openai-chat entry; a template with more than one entry (openai) needs --protocol, or set-url refuses (review I-1)
      const entries = isObject(template) && Array.isArray(template.protocols) ? template.protocols.length : 0;
      const which = entries > 1 ? ' --protocol openai-chat' : '';
      refused.push(`${settingOf(id)} is not an address Codeep 4 accepts: ${id} keeps ${safeText(keeps, 200)}; set it with codeep provider set-url ${id}${which} "<address>" and store its key with /login.`);
    } else {
      parts.push(`${settingOf(id)} ${ARROW} ${id} (${shownOrigin(value)})`);
    }
  }
  return { parts, refused };
}

/** What every Codeep 3 user is told once at the first Codeep 4 start (with or without a carried provider). */
export const CODEEP3_NOTICE = [
  'Codeep 4 no longer ships a list of providers: you choose your own provider and model, and they live in providers.json.',
  'Your Codeep 3 settings and keys were left as they were. Set up a provider with /provider add (recipes: https://codeep.dev/docs/providers/).',
  'To stay on Codeep 3: npm install -g codeep@3',
].join('\n');

/** The notice of a file the migration created (once, at the launch that created it). */
export function createdNotice(path: string, applied: AppliedAddresses, ids: readonly string[] = []): string {
  const { parts, refused } = appliedParts(applied);
  const first = `Codeep 4 created ${shownPath(path)} with your Codeep 3 ${ids.length === 1 ? 'provider' : 'providers'} ${ids.join(' and ')}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`;
  return [first, ...refused].join('\n');
}

/** Why the file could not be written, in a few words (the library's message names the step and the system error code, never a value from a file). */
export function failureReason(failure: StoreFailure): string {
  const text = String(failure.message ?? '').split(/[;.]/)[0].trim();
  const reason = text === '' ? failure.code : text.charAt(0).toLowerCase() + text.slice(1);
  return safeText(reason, 200);
}

/**
 * The notice of a migration that wrote nothing because this session's configuration is a throw-away one (review C-CV2): no refused-setting advice (its `set-url` would be refused
 * in this session too), once per launch until a launch can save settings.
 */
export function ephemeralNotice(path: string, applied: AppliedAddresses): string {
  const { parts } = appliedParts(applied);
  return `Codeep did not create ${shownPath(path)}: this session cannot save settings, so it cannot read your Codeep 3 settings either; it uses ollama and custom from memory${parts.length > 0 ? ` (${parts.join(', ')})` : ''} until a launch that can save settings creates the file.`;
}

/** The notice of a migration that could not be written (once per launch, every launch until it can). */
export function unwrittenNotice(path: string, reason: string, applied: AppliedAddresses): string {
  const { parts, refused } = appliedParts(applied);
  const first = `Codeep could not create ${shownPath(path)} (${reason}); this session uses the providers it would hold${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`;
  return [first, ...refused].join('\n');
}

// ---------------------------------------------------------------- the runner

/** What the runner needs from the program: where the file is, the inputs, and how to record and approve (config/providerReload.ts gives the real ones). */
export interface MigrationDeps {
  readonly file: string;
  readonly inputs: MigrationInputs;
  /**
   * false when the configuration cannot keep a standing decision (the throw-away `ephemeral` store): then NO file is written (its settings are the defaults, not the user's:
   * review C-CV2) and the approval is for this session only.
   */
  readonly persistent: boolean;
  /** Writes `migratedAddresses` into the configuration. May throw (then the record is kept for this session only). */
  record(value: MigratedAddresses): void;
  /** Writes an approved triple into the configuration. May throw (then it is approved for this session only). */
  approve(triple: ApprovedTriple): void;
  approveForSession(triple: ApprovedTriple): void;
  readonly now?: () => Date;
  /** File system calls of the writer and the reader (tests). */
  readonly fs?: FsOps;
  readonly pid?: number;
}

export type MigrationOutcome =
  /** The file is there (or is a link to nothing, unreadable, empty on purpose, read only): nothing was done. */
  | { readonly status: 'not-missing'; readonly notice: null }
  /** The file is missing and there is nothing to carry over: nothing was written (the start asks for a provider). `codeep3` says whether the inputs came from a 3.x setup. */
  | { readonly status: 'empty'; readonly codeep3: boolean; readonly notice: null }
  /** This launch created the file; the record and the approvals are written. */
  | { readonly status: 'created'; readonly path: string; readonly applied: AppliedAddresses; readonly notice: string }
  /** Another process created the file first: it is the file; nothing was recorded or approved here. */
  | { readonly status: 'conflict'; readonly notice: null }
  /** The file could not be written, or was not written from a throw-away configuration: this session uses the same providers from memory, with the record and the approval for this session only. */
  | { readonly status: 'unwritten'; readonly reason: string; readonly applied: AppliedAddresses; readonly notice: string };

/** The approvals the applied addresses carry: none. Only `ollama` and `custom` are carried, and neither reads an environment variable. */
export function migrationApprovals(_applied: AppliedAddresses): ApprovedTriple[] {
  return [];
}

/**
 * What every creation of the file from the migration does once the file IS written (the runner, and `codeep provider` when it creates the file itself): the record, then the
 * approvals (decisions O4, O5). Never throws: a configuration that refuses a write keeps the record for this session and approves for this session.
 */
export function afterMigrationCreated(applied: AppliedAddresses, deps: Pick<MigrationDeps, 'persistent' | 'record' | 'approve' | 'approveForSession' | 'now'>): void {
  const record: MigratedAddresses = { ...applied, at: (deps.now?.() ?? new Date()).toISOString() };
  try {
    deps.record(record);
  } catch {
    sessionRecord = record;
  }
  for (const triple of migrationApprovals(applied)) {
    try {
      if (deps.persistent) deps.approve(triple);
      else deps.approveForSession(triple);
    } catch {
      try { deps.approveForSession(triple); } catch { /* nothing more to do */ }
    }
  }
}

/**
 * The migration (see the header). Only a MISSING file is migrated; the file is created exclusively in ONE write (`updateProvidersFile` with a batch of adds over an empty seed and
 * `expect: { missing: true }`). Never throws.
 */
export function runProviderMigration(deps: MigrationDeps): MigrationOutcome {
  try {
    const load = loadProvidersFileWithDigest(deps.file, { client: 'cli', ...(deps.fs ? { fs: deps.fs } : {}) });
    if (load.status !== 'missing') return { status: 'not-missing', notice: null };
    const { elements, applied } = migratedElements(deps.inputs);
    if (elements.length === 0) return { status: 'empty', codeep3: isCodeep3Setup(deps.inputs), notice: null };
    // A throw-away configuration (`ephemeral`: the settings folder cannot be written) holds the DEFAULTS, not the user's customBaseUrl and ollamaUrl: a file written from them would
    // freeze the wrong addresses for good (no later launch migrates over an existing file). So nothing is written: this session uses the elements from memory, and the first
    // launch with the real configuration migrates (review C-CV2).
    if (!deps.persistent) return unwritten(deps, elements, applied, EPHEMERAL_REASON);
    const result = updateProvidersFile(
      deps.file,
      { kind: 'batch', operations: elements.map((element) => ({ kind: 'add' as const, element })) },
      { seed: [], expect: { missing: true }, ...(deps.fs ? { fs: deps.fs } : {}), ...(deps.pid !== undefined ? { pid: deps.pid } : {}) },
    );
    if (result.ok) {
      afterMigrationCreated(applied, deps);
      return { status: 'created', path: deps.file, applied, notice: createdNotice(deps.file, applied, elementIds(elements)) };
    }
    // another process created the file first (or changed it right after it was created): theirs is the file, and they recorded and approved
    if (result.code === 'conflict') return { status: 'conflict', notice: null };
    return unwritten(deps, elements, applied, failureReason(result));
  } catch {
    return { status: 'not-missing', notice: null };
  }
}

/** The ids of raw elements, in order. */
export function elementIds(elements: readonly unknown[]): string[] {
  return elements.flatMap((e) => (isObject(e) && typeof e.id === 'string' ? [e.id] : []));
}

/** Why a throw-away configuration writes no file (see the runner). */
export const EPHEMERAL_REASON = 'the settings folder cannot be written, so your Codeep 3 settings cannot be read';

/** The migration this session uses from memory: the elements, the record and the approvals for this session only; the next launch tries again (O7). */
function unwritten(deps: MigrationDeps, elements: unknown[], applied: AppliedAddresses, reason: string): MigrationOutcome {
  installUnwrittenMigration(deps.file, elements, reason);
  sessionRecord = { ...applied, at: (deps.now?.() ?? new Date()).toISOString() };
  for (const triple of migrationApprovals(applied)) {
    try { deps.approveForSession(triple); } catch { /* nothing more to do */ }
  }
  return { status: 'unwritten', reason, applied, notice: reason === EPHEMERAL_REASON ? ephemeralNotice(deps.file, applied) : unwrittenNotice(deps.file, reason, applied) };
}
