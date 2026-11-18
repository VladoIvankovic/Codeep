/**
 * Where API keys live, per (provider id, origin) (Codeep 4.0, phase 3, step 3.4; SCHEMA 16).
 *
 * A key belongs to a SLOT, `<provider id>@<origin of the address the request goes to>` (config/keyOrigin.ts). This module is the one
 * resolver and the one store behind `getApiKey`, `loadApiKey`, `loadAllApiKeys`, `setApiKey`, `clearApiKey` of config/index.ts, which
 * only give it the configuration, the secure storage, the environment and the two facts it cannot know (the names an `envKey` lists, and
 * the origin a provider sends to today). It has no import of config/index.ts, so it is tested with a configuration of its own.
 *
 * ONE ORDER (SCHEMA 16.1, 21 #10; decision L4), for a (provider id, origin):
 *   1. the first SET, NON-EMPTY variable of the provider's `envKey` (the registry's list, in its order), and only for an APPROVED triple
 *      (id, origin, variable) (config/keyApproval.ts, SCHEMA 16.3);
 *   2. the key stored for the slot.
 * The environment is read when the key is asked for (it is the process's own, and a variable the shell sets later is the shell's business),
 * the stored keys are loaded into a cache by `load`/`loadAll`. The 3.x pair of loaders (one ranked ZHIPUAI_API_KEY above the keychain, the other
 * below it; one read the environment of every provider, the other of one) is gone: a key is asked for through `get` and nothing else.
 *
 * STORAGE (SCHEMA 16.2; decision L6): the secure storage (keychain, else the plaintext map `apiKeys` of the configuration) is addressed by
 * the slot as an opaque name: keychain account `api-key-<id>@<origin>`, map entry `apiKeys["<id>@<origin>"]`. The non-secret index is
 * `configuredProviders` (a list of slots). The 3.x records (`api-key-<id>`, `apiKeys[<id>]`, `providerApiKeys`, `apiKey`, the index
 * `configuredProviderIds`) are READ, once per provider, and copied into a bound record; they are never deleted by that (a 3.x build can
 * still run until 4.1), except the two plaintext legacy fields, which were always wiped once their key reached secure storage.
 *
 * ADOPTION (decision L7), the only way an old record becomes a bound one:
 *   - only for a provider that has NO bound slot at all (the persisted index decides; there is no memory of it in the process): a provider
 *     that already has a slot, for ANY origin, is never adopted again, or a changed address would "find" the old key and carry it to the
 *     new origin, which is exactly what P2 forbids; and the index is not the only memory: the adoption leaves a marker (`<id>@adopted`, the
 *     slot it bound to) in the secure storage, which a lost configuration file cannot forget (see `markerOf`; review C-1);
 *   - every `load` is an adoption point, also one that an approved environment variable answers (review C-1);
 *   - a key that lived in the KEYCHAIN is never copied into the plaintext file by an adoption (review C-2): when the keychain refuses the
 *     new record, the copy is taken out again and the old records stay for the next start;
 *   - the key is bound to the origin 3.x sent it to (`adoptionOrigin`: the address of the BUILT-IN template, moved for `openai`, `custom` and `ollama` by what the migration of
 *     step 3.6a RECORDED it wrote into the file for `OPENAI_BASE_URL`, `customBaseUrl` and `ollamaUrl`, or, without a record, by their live values through the migration's rule
 *     (`wouldApply`), never by the file), SCHEMA 19.1: "a key is never bound to an origin it was not used with". Never the origin the registry gives another id today: from step 3.5b1 the registry can be a providers.json that puts any address on any id
 *     (config/adoptionOrigin.ts, config/index.ts `adoptionOverrides`);
 *   - a provider with no address (retired, unknown, a prototype name) is not adopted and its old records stay as they are;
 *   - the order of the old records: keychain `api-key-<id>`, the plaintext map entry, the `providerApiKeys` entry, the old `apiKey` field
 *     (z.ai's); the first one that holds a key wins;
 *   - `loadAll` looks at the providers the old stores NAME (the old index, the old map, the array, the single field) and probes nothing else:
 *     the keychain is not asked for 24 providers at every start (on macOS every read can raise a dialog).
 *
 * THE FILE MODE (decision L11) is checked by the plaintext layer itself (utils/keychain.ts `FallbackStorage`, config/configStore.ts): a
 * bound record that cannot be stored there is not stored, and `set` throws the typed error `KeyNotStoredError`, which the callers print.
 */
import { autoApproved, isApproved, isListed, normalizeTriples, PASTABLE_ID, withTriple, withoutTriple } from './keyApproval';
import type { ApprovedTriple } from './keyApproval';
import { KeyNotStoredError } from './configStore';
import type { ConfigStoreKind } from './configStore';
import { idOfSlot, parseSlot, slotOf } from './keyOrigin';
import { safeText } from '../providers/util';

/**
 * The sentence of a key that has no slot (step 3.5c3b L6, critic N5): it names the id through safeText and says how to give the provider an address: the command
 * when the id can be pasted into one (the id only inside the command), else the file.
 */
export function noAddressSentence(id: string): string {
  const how = PASTABLE_ID.test(id) ? `Change it with: codeep provider set-url ${id} "<address>"` : 'Change its address in providers.json.';
  return `The key was not saved: ${safeText(id)} has no valid address to bind it to. ${how}`;
}

/** Step 3.5c3b L4: an empty key is never stored (3.14.0's /login stored '' for Ollama and the custom endpoint). */
export const EMPTY_KEY_SENTENCE = 'An empty key is not stored.';

/** The part of utils/keychain.ts's `SecureStorage` this module needs (a name is opaque to it). */
export interface KeyBackend {
  getApiKey(name: string): Promise<string | null>;
  setApiKey(name: string, apiKey: string): Promise<void>;
  deleteApiKey(name: string): Promise<void>;
  hasApiKey(name: string): Promise<boolean>;
  /** `hasApiKey` that THROWS when the keychain read fails (utils/keychain.ts SmartStorage); optional: without it `hasApiKey` is used. */
  hasApiKeyStrict?(name: string): Promise<boolean>;
  isKeychainAvailable?(): Promise<boolean>;
  /** The record without the keychain probe and without a log line, and whether the keychain answered for it (utils/keychain.ts SmartStorage); optional. */
  readWithoutProbe?(name: string): Promise<{ value: string | null; answered: boolean }>;
}

export interface KeyConfig {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export interface KeyStoreDeps {
  config: KeyConfig;
  secure: () => KeyBackend;
  env: () => Readonly<Record<string, string | undefined>>;
  /** The `envKey` names of the provider in the registry (empty for a provider that has none or is unknown). */
  envNames: (providerId: string) => readonly string[];
  /**
   * The origin the provider sends to today (override included), or null when it has no address. Used where the CURRENT address is what is meant: a logout removes the slot of
   * today's address too. It is NOT what an adoption binds to: see `adoptionOrigin`.
   */
  effectiveOrigin: (providerId: string) => string | null;
  /**
   * The origin a 3.x record is adopted at (step 3.5b1 O11): the address 3.x really used (the BUILT-IN template of the id and the overrides 3.x knew), never what the registry says today,
   * because the registry can be a user's providers.json that names any address for any id. Null for an id with no 3.x record to adopt (no template).
   */
  adoptionOrigin: (providerId: string) => string | null;
  /** Where the configuration lies (configStoreKind): `ephemeral` reads and writes no approval from a file. */
  kind: () => ConfigStoreKind;
  /**
   * A variable this shell pairs with ANOTHER address than the request's origin (OPENAI_API_KEY while OPENAI_BASE_URL names another origin, or no address 4.0 accepts: review
   * B-1, A-1 of 3.6a, for every provider): never read, whatever is approved, and never offered for approval (an approval would change nothing). Absent: nothing is withheld.
   */
  envWithheld?: (providerId: string, origin: string | null, variable: string) => boolean;
}

/**
 * Credentials kept in the same secure storage under a plain name that are NOT a provider's key. utils/telegramCredentials.ts stores the bot token as `telegram`; a
 * test there pins that this list holds its name (config/ cannot import utils/, so the two are tied by that test and not by an import).
 */
export const NON_PROVIDER_CREDENTIALS: readonly string[] = ['telegram'];

interface LegacyEntry { providerId?: unknown; apiKey?: unknown }

const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);
const asStringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== '';

export interface KeyStore {
  /** The key for (id, origin): approved environment first, then the stored key of the slot; '' for none. Synchronous: `load*` fills the cache. */
  get(providerId: string, origin: string | null): string;
  /** The key from the environment alone (approved variable), '' for none. What `codeep account push` leaves out and names. */
  envKey(providerId: string, origin: string | null): string;
  /** The first variable of `envKey` that is set and non-empty but NOT approved for (id, origin), or null. Its name only, never the value. */
  unapprovedVariable(providerId: string, origin: string | null): string | null;
  /**
   * The variable `envKey` reads for (id, origin): the first that is set, non-empty, approved and not withheld, or null (step 3.5c3b L5: the mirror of `envKey`,
   * which returns its VALUE). Its name only, never the value.
   */
  approvedVariable(providerId: string, origin: string | null): string | null;
  /**
   * Whether the triple is approved by the standard configuration's list (what `codeep keys revoke` removes): not only for this session, and not the automatic
   * approval of a built-in template at its own address (that one cannot be revoked).
   */
  revocableApproval(providerId: string, origin: string | null, variable: string): boolean;
  /**
   * Whether the 3.x record of the id (the bare `api-key-<id>` keychain account, the plaintext `apiKeys[<id>]`, the `providerApiKeys` entry, z.ai's single field)
   * may hold a key waiting for adoption (step 3.5c3b L4, Q11): true for a NON-EMPTY key; false when the records answer with none (3.14.0's /login stored '' for
   * Ollama and the custom endpoint: such a record is no key). A keychain that cannot be read cannot tell, and then the answer is true, as before Q11 (review C-5),
   * unless the plaintext map holds an entry of its own for the id. Reads with the backend's `readWithoutProbe` when it has one (no probe item is written, no log
   * line: review F-1); adopts, writes and deletes nothing.
   */
  legacyKeyHeld(providerId: string): Promise<boolean>;
  /** `get`, after adopting the provider's old record and reading the slot into the cache. */
  load(providerId: string, origin: string | null): Promise<string>;
  /** The key stored for the slot (after adoption), never the environment's; the cache is left alone. */
  loadStored(providerId: string, origin: string | null): Promise<string>;
  /** Adopt every provider the old stores name, sweep bound plaintext into the keychain, and read every slot of the index into the cache. */
  loadAll(): Promise<void>;
  /** Store a key for the slot (cache first, then the secure storage, then the index). Throws `KeyNotStoredError` when the key is empty, there is no slot, or the key cannot be kept. */
  set(key: string, providerId: string, origin: string | null): Promise<void>;
  /** Remove every slot of the provider (any origin) and its old records, and the old plaintext fields; true once nothing is left. */
  clear(providerId: string): Promise<boolean>;
  /** The provider ids that have a key stored (a bound slot, or still only an old index entry), in index order. */
  configuredIds(): string[];
  /** The origins the provider has a slot for. */
  slotOrigins(providerId: string): string[];
  /** The triples approved for reading an environment variable: the standard configuration's list, or only the session's in an `ephemeral` store. */
  approvals(): ApprovedTriple[];
  approved(providerId: string, origin: string | null, variable: string): boolean;
  /** Writes the triple to the configuration. Refuses (throws) in an `ephemeral` store: nothing there is a place for a standing decision. */
  approve(triple: ApprovedTriple): void;
  revoke(triple: ApprovedTriple): void;
  /** Approves the triple for this process only (a future prompt, step 3.5); allowed in every store. */
  approveForSession(triple: ApprovedTriple): void;
  /** Moves the ONE stored key of (id, `from`) to (id, `to`): copy, read back, then delete the source (step 3.5b2 O8). See `MoveSlotResult`; never throws, never loses the key. */
  moveSlot(providerId: string, from: string, to: string): Promise<MoveSlotResult>;
}

/**
 * What `moveSlot` did (step 3.5b2 O8). The key itself is in none of them.
 *   moved               the key is stored for `to` (read back equal), the record for `from` is gone, the index and the cache say so;
 *   source-kept         the key is stored for `to` (read back equal), but the record for `from` could not be removed, or its removal could not be checked: it may still hold
 *                       the key (it stays in the index);
 *   not-written         the key could not be written for `to`, or did not read back equal (that copy was taken out again): the key is where it was, at `from`;
 *   destination-taken   `to` already holds a key: nothing was touched;
 *   no-key              nothing is stored for `from` (after the adoption of a 3.x record): nothing was touched;
 *   invalid             `from` or `to` is not an origin, the id cannot have a slot, or the two are the same slot: nothing was touched.
 */
export type MoveSlotResult = { readonly status: 'moved' | 'source-kept' | 'not-written' | 'destination-taken' | 'no-key' | 'invalid' };

export function createKeyStore(deps: KeyStoreDeps): KeyStore {
  const cache = new Map<string, string>();
  const session: ApprovedTriple[] = [];
  const inflight = new Map<string, Promise<void>>();
  let inflightAll: Promise<void> | null = null;
  const { config } = deps;

  // ---------------------------------------------------------------- approvals

  function approvals(): ApprovedTriple[] {
    const stored = deps.kind() === 'ephemeral' ? [] : normalizeTriples(config.get('approvedEnvKeys'));
    return normalizeTriples([...stored, ...session]);
  }
  const approved = (id: string, origin: string | null, variable: string): boolean => isApproved(approvals(), id, origin, variable);

  // ---------------------------------------------------------------- the resolver

  function envKey(id: string, origin: string | null): string {
    if (slotOf(id, origin) === null) return '';
    const env = deps.env();
    for (const name of deps.envNames(id)) {
      if (!hasOwn(env, name)) continue;
      if (deps.envWithheld?.(id, origin, name) === true) continue;
      const value = env[name];
      if (nonEmpty(value) && approved(id, origin, name)) return value;
    }
    return '';
  }

  function unapprovedVariable(id: string, origin: string | null): string | null {
    if (slotOf(id, origin) === null) return null;
    const env = deps.env();
    for (const name of deps.envNames(id)) {
      if (hasOwn(env, name) && nonEmpty(env[name]) && deps.envWithheld?.(id, origin, name) !== true && !approved(id, origin, name)) return name;
    }
    return null;
  }

  // the mirror of envKey, line for line, that names the variable instead of returning its value (keyStore.approved.test.ts holds the two together)
  function approvedVariable(id: string, origin: string | null): string | null {
    if (slotOf(id, origin) === null) return null;
    const env = deps.env();
    for (const name of deps.envNames(id)) {
      if (!hasOwn(env, name)) continue;
      if (deps.envWithheld?.(id, origin, name) === true) continue;
      const value = env[name];
      if (nonEmpty(value) && approved(id, origin, name)) return name;
    }
    return null;
  }

  function revocableApproval(id: string, origin: string | null, variable: string): boolean {
    if (deps.kind() === 'ephemeral' || autoApproved(id, origin, variable)) return false;
    return isListed(normalizeTriples(config.get('approvedEnvKeys')), id, origin, variable);
  }

  function get(id: string, origin: string | null): string {
    const slot = slotOf(id, origin);
    if (slot === null) return '';
    return envKey(id, origin) || cache.get(slot) || '';
  }

  // ---------------------------------------------------------------- the index

  const slotIndex = (): string[] => asStringList(config.get('configuredProviders'));
  const oldIndex = (): string[] => asStringList(config.get('configuredProviderIds'));
  const slotsOf = (id: string): string[] => slotIndex().filter((slot) => parseSlot(slot)?.id === id);

  function addSlot(slot: string): void {
    const list = slotIndex();
    if (!list.includes(slot)) config.set('configuredProviders', [...list, slot]);
  }
  function removeSlot(slot: string): void {
    const list = slotIndex();
    if (list.includes(slot)) config.set('configuredProviders', list.filter((s) => s !== slot));
  }
  function removeOldIndexId(id: string): void {
    const list = oldIndex();
    if (list.includes(id)) config.set('configuredProviderIds', list.filter((s) => s !== id));
  }

  // ---------------------------------------------------------------- adoption

  /** The old plaintext records, as the configuration holds them now. */
  const legacyArray = (): LegacyEntry[] => (Array.isArray(config.get('providerApiKeys')) ? (config.get('providerApiKeys') as LegacyEntry[]) : []);
  const legacySingle = (): string => (typeof config.get('apiKey') === 'string' ? (config.get('apiKey') as string) : '');
  const oldMap = (): Record<string, unknown> => {
    const map = config.get('apiKeys');
    return map !== null && typeof map === 'object' ? (map as Record<string, unknown>) : {};
  };

  /** The names the old stores hold a record for: the old index, the old plaintext map (not the bound entries), the array, and z.ai for the single field. */
  function legacyNames(): string[] {
    const names: string[] = [...oldIndex()];
    for (const name of Object.keys(oldMap())) if (!name.includes('@')) names.push(name);
    for (const entry of legacyArray()) if (entry && nonEmpty(entry.providerId) && nonEmpty(entry.apiKey)) names.push(entry.providerId);
    if (legacySingle()) names.push('z.ai');
    return [...new Set(names)];
  }

  /**
   * THE DURABLE MEMORY OF AN ADOPTION (review C-1). The index (`configuredProviders`) says "this provider already has a slot", and it lives in the configuration file,
   * which can be deleted, restored from a backup, or replaced by pointing CODEEP_CONFIG_DIR at an empty folder. The 3.x record is kept until 4.1 and the keychain is
   * global, so without a second memory a lost index would adopt the same old key AGAIN at whatever address is current: the copy to a second origin that P2 forbids.
   * So the adoption leaves `<id>@adopted` = the slot it bound to, in the SECURE storage next to the key itself (not a secret: the name of a slot). `<id>@adopted` is
   * not a slot (`adopted` is no origin: `parseSlot` says null), so nothing else reads it as one. It is read only when an old record is found, so a provider that
   * never had one costs no extra read.
   */
  const markerOf = (id: string): string => `${id}@adopted`;
  async function adoptedSlot(backend: KeyBackend, id: string): Promise<string | null> {
    try {
      const marked = await backend.getApiKey(markerOf(id));
      const parsed = nonEmpty(marked) ? parseSlot(marked) : null;
      return parsed !== null && parsed.id === id ? (marked as string) : null;
    } catch {
      return null;
    }
  }

  /** Adopt the old record of ONE provider into a bound one. Never throws. */
  function adopt(id: string): Promise<void> {
    const running = inflight.get(id);
    if (running) return running;
    const run = (async () => {
      // In a throw-away configuration (a session that could not save settings) the index that remembers "this provider was adopted, at that origin" is gone at exit, so the next
      // session would adopt again, possibly at another address: exactly the copy P2 forbids. Nothing is adopted there; a key stored with /login still works (its slot is read directly).
      if (deps.kind() === 'ephemeral') return;
      if (slotsOf(id).length > 0) return; // bound already, for some origin: never again, never for another
      const slot = slotOf(id, deps.adoptionOrigin(id));
      if (slot === null) return; // no address (or no template): the old records stay as they are
      const backend = deps.secure();
      let key: string | null = null;
      let fromKeychain = false;
      try {
        const stored = await backend.getApiKey(id); // the keychain account `api-key-<id>`, then the plaintext map entry `apiKeys[<id>]`
        if (nonEmpty(stored)) {
          key = stored;
          // SmartStorage answers with the keychain first and the plaintext map second: a value the map does not hold lived in the keychain
          fromKeychain = !(hasOwn(oldMap(), id) && oldMap()[id] === stored);
        }
      } catch { /* an unreadable keychain has no key to adopt */ }
      if (key === null) {
        const entry = legacyArray().find((e) => e && e.providerId === id && nonEmpty(e.apiKey));
        if (entry) key = entry.apiKey as string;
      }
      if (key === null && id === 'z.ai' && legacySingle()) key = legacySingle();
      if (key === null) return;
      // Adopted before (the index was lost, or never written): heal the index, bind nothing new. The key is the one already at that slot, if it is still there.
      const earlier = await adoptedSlot(backend, id);
      if (earlier !== null) {
        if (await backend.hasApiKey(earlier).catch(() => false)) addSlot(earlier);
        return;
      }
      const before = hasOwn(oldMap(), slot) ? oldMap()[slot] : undefined;
      try {
        await backend.setApiKey(slot, key);
      } catch {
        return; // not stored: every old record stays, the next start tries again
      }
      // SmartStorage does not throw when the keychain refuses a write: it keeps the key in the plaintext map instead. A key that LIVED in the keychain is not copied into the
      // file by a background adoption that nobody asked for (review C-2; 3.x never did): take that copy out again and leave every old record as it is, the next start tries
      // again. This session still uses the key, from memory only.
      if (fromKeychain && hasOwn(oldMap(), slot) && oldMap()[slot] !== before) {
        const map = { ...oldMap() };
        if (before === undefined) delete map[slot]; else map[slot] = before;
        config.set('apiKeys', map);
        cache.set(slot, key);
        return;
      }
      addSlot(slot);
      cache.set(slot, key);
      try {
        await backend.setApiKey(markerOf(id), slot);
      } catch { /* the slot is stored and indexed; the marker only hardens against a lost index */ }
      // The plaintext legacy fields of THIS provider are wiped only after the bound record was written (the last copy of a secret is never
      // destroyed before a new one exists), whichever of the old records the key came from: a plaintext copy the new store no longer reads
      // is a secret left lying in the file for nothing.
      if (legacyArray().some((e) => e && e.providerId === id)) config.set('providerApiKeys', legacyArray().filter((e) => !(e && e.providerId === id)));
      if (id === 'z.ai' && legacySingle()) config.set('apiKey', '');
      settleSecuredFlag();
    })().finally(() => { inflight.delete(id); });
    inflight.set(id, run);
    return run;
  }

  /** The records `adopt` reads, in its order, and nothing else: whether a 3.x record of the id may hold a key waiting for adoption (see KeyStore.legacyKeyHeld). */
  async function legacyKeyHeld(id: string): Promise<boolean> {
    const backend = deps.secure();
    let stored: string | null = null;
    let answered = false;
    try {
      // the keychain account `api-key-<id>`, then the plaintext map entry `apiKeys[<id>]`; '' in the keychain reads as none
      if (backend.readWithoutProbe) ({ value: stored, answered } = await backend.readWithoutProbe(id));
      else { stored = await backend.getApiKey(id); answered = true; }
    } catch { /* cannot tell */ }
    if (nonEmpty(stored)) return true;
    if (legacyArray().some((e) => e && e.providerId === id && nonEmpty(e.apiKey))) return true;
    if (id === 'z.ai' && legacySingle() !== '') return true;
    // a keychain that gave no answer may still hold the key (locked, an access prompt refused): the old index's answer stands (review C-5), unless the plaintext map
    // holds the id's own entry (3.14.0 wrote its '' there when it had no keychain)
    return !answered && !hasOwn(oldMap(), id);
  }

  /**
   * Bound plaintext entries are moved into the keychain when it is usable (the old sweep, for slots only: an old-style PROVIDER entry is never touched, it stays for a
   * rollback to 3.x). The credentials that are not providers' keys (the Telegram bot token) are moved too (review C-7): nothing adopts them, they have no old twin to keep
   * for a rollback (3.x reads the keychain first), and a plaintext copy would otherwise lie in the file for ever once the keychain is back. They are never indexed.
   */
  async function sweepBoundPlaintext(): Promise<void> {
    const backend = deps.secure();
    const bound = Object.entries(oldMap()).filter(([name, key]) => (parseSlot(name) !== null || NON_PROVIDER_CREDENTIALS.includes(name)) && nonEmpty(key));
    if (bound.length === 0) return;
    if (!backend.isKeychainAvailable || !(await backend.isKeychainAvailable())) return;
    for (const [name, key] of bound) {
      try { await backend.setApiKey(name, key as string); } catch { /* the entry stays where it is */ }
    }
  }

  async function readSlots(): Promise<void> {
    const backend = deps.secure();
    for (const slot of slotIndex()) {
      if (parseSlot(slot) === null) continue;
      const key = await backend.getApiKey(slot).catch(() => null);
      if (nonEmpty(key)) cache.set(slot, key);
    }
  }

  // ---------------------------------------------------------------- loading

  /** 3.x flagged a store "secured" once no plaintext legacy key was left in the configuration; SmartStorage still reads the flag. */
  function settleSecuredFlag(): void {
    if (legacyArray().length === 0 && !legacySingle() && config.get('keysSecured') !== true) config.set('keysSecured', true);
  }

  async function loadAll(): Promise<void> {
    if (inflightAll) return inflightAll;
    inflightAll = (async () => {
      for (const id of legacyNames()) await adopt(id);
      settleSecuredFlag();
      await sweepBoundPlaintext();
      await readSlots();
    })().finally(() => { inflightAll = null; });
    return inflightAll;
  }

  async function readStored(slot: string): Promise<string> {
    const key = await deps.secure().getApiKey(slot).catch(() => null);
    // A string or nothing: the plain-text map answers a name like `constructor` with Object's own member.
    return typeof key === 'string' ? key : '';
  }

  async function loadStored(id: string, origin: string | null): Promise<string> {
    const slot = slotOf(id, origin);
    if (slot === null) { settleSecuredFlag(); return ''; } // 3.x flagged the store on every stored read, whatever the name
    await adopt(id);
    settleSecuredFlag();
    return readStored(slot);
  }

  async function load(id: string, origin: string | null): Promise<string> {
    const slot = slotOf(id, origin);
    if (slot === null) { settleSecuredFlag(); return ''; }
    // Every load is an adoption point (L7), also one that an approved environment variable then answers: left for a LATER load, the old key would be bound to the address
    // of THAT day (review C-1), which is exactly the carry to a second origin P2 forbids.
    await adopt(id);
    settleSecuredFlag();
    const fromEnv = envKey(id, origin);
    if (fromEnv) return fromEnv;
    const stored = await readStored(slot);
    if (stored) cache.set(slot, stored);
    return stored;
  }

  // ---------------------------------------------------------------- writing

  async function set(key: string, id: string, origin: string | null): Promise<void> {
    if (key === '') throw new KeyNotStoredError(EMPTY_KEY_SENTENCE);
    const slot = slotOf(id, origin);
    if (slot === null) throw new KeyNotStoredError(noAddressSentence(id));
    // The synchronous cache is updated first, so callers that fire and forget still see the key at once; a failure below is thrown for them to report.
    cache.set(slot, key);
    await deps.secure().setApiKey(slot, key);
    addSlot(slot);
    // No plaintext key was written to the old fields, so the store is "secured".
    config.set('keysSecured', true);
  }

  async function clear(id: string): Promise<boolean> {
    const backend = deps.secure();
    const slots = new Set<string>(slotsOf(id));
    for (const name of Object.keys(oldMap())) if (parseSlot(name)?.id === id) slots.add(name);
    const today = slotOf(id, deps.effectiveOrigin(id));
    if (today !== null) slots.add(today);
    // and every slot this process has a key cached for, whatever the index says: a logout must not leave a key in memory or in a store it loaded from
    for (const slot of cache.keys()) if (parseSlot(slot)?.id === id) slots.add(slot);
    // the old records go too, or the adoption of the next start would bring a logged-out key back
    const names = [...slots, id];
    for (const name of names) {
      try { await backend.deleteApiKey(name); } catch { /* verified below */ }
    }
    config.set('providerApiKeys', legacyArray().filter((e) => !(e && e.providerId === id)));
    if (id === 'z.ai' && legacySingle()) config.set('apiKey', '');
    let allGone = true;
    for (const name of names) {
      if (await backend.hasApiKey(name)) { allGone = false; continue; }
      if (name === id) removeOldIndexId(id);
      else { cache.delete(name); removeSlot(name); }
    }
    // The marker of the adoption goes LAST and only when the old record is gone too: a record that refuses to die, with its marker deleted, would be adopted again by the next
    // start (a logged-out key brought back); with the marker kept, that start finds the provider adopted, binds nothing and the key stays logged out.
    if (allGone) {
      try { await backend.deleteApiKey(markerOf(id)); } catch { /* verified below */ }
      if (await backend.hasApiKey(markerOf(id))) allGone = false;
    }
    return allGone;
  }

  /**
   * MOVING ONE KEY between two origins of a provider (step 3.5b2 O8, O12; SCHEMA 16.1 "offers to move the old key to the new origin"). Only on the user's explicit yes (the command
   * asks, or `--move-key`). Copy first, then delete, and only the ONE record of `from`: `clear(id)` would remove every origin and the 3.x records, which is a logout, not a move.
   *   0. the provider's 3.x record is adopted first (it is a bound record after that, at the address 3.x used; a move that ran before the adoption would not see it, and the next
   *      start would bind the old key at the template's address again, where the user just moved it away from);
   *   1. the key of `from` is read; nothing there: `no-key`;
   *   2. `to` already holds a key: nothing is touched (`destination-taken`; the user's other key is not overwritten); a keychain that cannot TELL (its read fails) is not "free":
   *      nothing is touched either (`not-written`; the strict probe `hasApiKeyStrict`, review C-1);
   *   3. the key is written for `to` and READ BACK; not equal (or a failure), or the copy landed in the plaintext map although the key came from the keychain (SmartStorage turns the
   *      keychain off for the process when it refuses a write): the copy is taken out again and the key stays at `from` (`not-written`; review C-2);
   *   4. only now: `to` goes into the index and the cache; the record of `from` is deleted (the keychain item and the plaintext copy of that one name: the backend's delete does both)
   *      and its absence verified; then `from` leaves the index and the cache. A delete that does not take (or cannot be verified) leaves `from` as it is (`source-kept`): never a key lost.
   * The adoption marker (`<id>@adopted`) that names `from` is pointed at `to` (best effort), so that a lost index heals to where the key is now.
   * Note (SmartStorage, utils/keychain.ts): a keychain that refuses the write silently stores the copy in the private plaintext configuration instead, and from then on its delete
   * and its check see the plaintext map only; a move whose source is a keychain record therefore refuses (step 3) rather than report "moved" and leave that record behind. A move whose
   * source is already in the plaintext map (no keychain at all) moves inside the map.
   */
  async function moveSlot(id: string, from: string, to: string): Promise<MoveSlotResult> {
    const source = slotOf(id, from);
    const target = slotOf(id, to);
    if (source === null || target === null || source === target) return { status: 'invalid' };
    const backend = deps.secure();
    let key: string;
    try {
      await adopt(id);
      key = await readStored(source);
    } catch {
      return { status: 'not-written' }; // nothing was written; the record of `from` (if any) is as it was
    }
    if (!key) return { status: 'no-key' };
    // A keychain read that FAILS must not read as "no key here" (the lenient hasApiKey swallows it into false): the user's other key at `to` would be overwritten (review C-1)
    const holds = (name: string): Promise<boolean> => (backend.hasApiKeyStrict ? backend.hasApiKeyStrict(name) : backend.hasApiKey(name));
    let taken: boolean;
    try {
      taken = await holds(target);
    } catch {
      return { status: 'not-written' }; // cannot tell whether `to` holds a key: touch nothing
    }
    if (taken) return { status: 'destination-taken' };
    // SmartStorage does not throw when the keychain refuses this write: it turns the keychain off for the process and keeps the copy in the plaintext map, and from then on its
    // delete and its check look at the map only, so a keychain record of `from` could neither be removed nor be seen ("moved", with the old record left behind and unindexed).
    // Such a copy is taken out again and the key stays where it was (as adopt() does; review C-2).
    const keychainBefore = backend.isKeychainAvailable ? await backend.isKeychainAvailable().catch(() => false) : false;
    const fromKeychain = !(hasOwn(oldMap(), source) && oldMap()[source] === key);
    let back: string | null = null;
    try {
      await backend.setApiKey(target, key);
      back = await backend.getApiKey(target);
    } catch {
      back = null;
    }
    const keychainAfter = backend.isKeychainAvailable ? await backend.isKeychainAvailable().catch(() => false) : false;
    if (back !== key || (keychainBefore && !keychainAfter) || (fromKeychain && hasOwn(oldMap(), target))) {
      // `to` was empty a moment ago: what is there now is this attempt's, and it goes again
      try { await backend.deleteApiKey(target); } catch { /* the key is still at `from` either way */ }
      return { status: 'not-written' };
    }
    // from here on the key is safely at `to`: a failure can only leave it at both places
    try {
      addSlot(target);
      cache.set(target, key);
      try { await backend.deleteApiKey(source); } catch { /* verified below */ }
      let gone = false;
      // the strict probe here too: a delete that did not take, plus a read that failed, must not pass for "gone" (it would leave an unindexed record behind)
      try { gone = !(await holds(source)); } catch { gone = false; }
      if (!gone) return { status: 'source-kept' };
      removeSlot(source);
      cache.delete(source);
    } catch {
      const still = await backend.hasApiKey(source).catch(() => true);
      return { status: still ? 'source-kept' : 'moved' };
    }
    if ((await adoptedSlot(backend, id)) === source) {
      try { await backend.setApiKey(markerOf(id), target); } catch { /* the marker only hardens against a lost index */ }
    }
    return { status: 'moved' };
  }

  return {
    get,
    envKey,
    unapprovedVariable,
    approvedVariable,
    revocableApproval,
    legacyKeyHeld,
    load,
    loadStored,
    loadAll,
    set,
    clear,
    configuredIds: () => [...new Set([...slotIndex().map(idOfSlot), ...oldIndex()])],
    slotOrigins: (id) => slotsOf(id).map((slot) => parseSlot(slot)!.origin),
    approvals,
    approved,
    approve: (triple) => {
      if (deps.kind() === 'ephemeral') throw new KeyNotStoredError('Nothing was approved: this session cannot save settings, so a standing approval has nowhere to be kept.');
      config.set('approvedEnvKeys', withTriple(normalizeTriples(config.get('approvedEnvKeys')), triple));
    },
    revoke: (triple) => {
      if (deps.kind() === 'ephemeral') {
        for (let i = session.length - 1; i >= 0; i--) if (withoutTriple([session[i]], triple).length === 0) session.splice(i, 1);
        return;
      }
      config.set('approvedEnvKeys', withoutTriple(normalizeTriples(config.get('approvedEnvKeys')), triple));
      for (let i = session.length - 1; i >= 0; i--) if (withoutTriple([session[i]], triple).length === 0) session.splice(i, 1);
    },
    approveForSession: (triple) => {
      session.splice(0, session.length, ...withTriple(session, triple));
    },
    moveSlot,
  };
}

