/**
 * The differences between the recorded keys corpus (the 3.14.0 callers, HEAD 4a6c153) and the live callers that are INTENDED (step 3.4).
 *
 * Each entry names a CAUSE; a difference is accepted by an entry only when (1) the entry is the cause of that difference (decided from the old and the new value
 * and the case) and (2) the WHOLE live case equals what the rules of keysModel.ts predict for it (the model is written out from the spec, not from keyStore.ts):
 * so an entry cannot excuse an extra change next to the one it names, and it accepts nothing outside its predicate. keysAllowlist.test.ts holds the negative
 * controls, written WITH each entry; the corpus test fails when a difference has no entry, when two entries claim one, when an entry accepts nothing, and when a
 * provider or a (provider|path) pair an entry must hit is never hit.
 *
 * Step 3.4. Entries (SCHEMA 21 #10, SCHEMA 16.1 P2, and what L1, L6 and L7 of the 3.4 spec imply):
 *   10-env-not-approved   SCHEMA 21 #10 / 16.3 (L5)  an environment variable is read only for an approved triple (provider id, origin, variable): at an address the
 *                         provider does not own by template the variable of the provider is NOT read any more. Step 3.6a: a cell with OPENAI_BASE_URL is MIGRATED
 *                         (wiring/migratedRoute.ts) and the migration approves the proxy (O5), so that cell reads the variable as 3.x did; what is left are the
 *                         `switch` cells, whose address changes after the migration (the approval does not follow it).
 *   10-env-first          SCHEMA 21 #10 / 16.1 (L4)  one order, environment first: ZHIPUAI_API_KEY above a stored key for z.ai in loadAllApiKeys (3.x ranked it
 *                         below there and above in loadApiKey); and an approved variable is visible without a load, where 3.x showed the cache only
 *   16-bound-to-origin    SCHEMA 16.1 P2 (L3, L7)   a stored key is sent only to the origin it is bound to: a key loaded under one address is not found under another
 *                         (the address changed, or asked for an address the provider does not offer)
 *   1-no-address-no-key   L1 / L7 (and SCHEMA 21 #15 for the names of Object.prototype)  a provider with no address (unknown id, other capitals, `constructor`) has no
 *                         origin: no slot, no key, nothing is stored (3.x stored and returned a key for any name)
 *   7-adoption-order      L7  a 3.x record is adopted in ONE order: keychain account, plaintext map, legacy array, legacy single field (3.x gave map over array over
 *                         keychain in loadAllApiKeys and keychain over the rest in loadApiKey, by accident of the order of its writes)
 *   6-bound-records       SCHEMA 16.2 (L6, L7)  what the stores hold afterwards: bound records and the new index next to the 3.x records, which are neither deleted
 *                         nor re-written (3.x moved plaintext into the keychain and re-wrote its index)
 * A request that loses its key (the address changed, or the provider has none) is REFUSED before it leaves, with an ApiError 401 (L3, L12): that is the
 * consequence of one of the causes above, not a cause of its own, and the `req` cells below are predicted from the key.
 */
import type { CellDifference } from './keys';
import { canonicalJson, flatten } from './keys';
import { hasEntry } from './addressAllowlist';
import {
  CATALOGUE, MIGRATION_APPROVALS, adoptable, envKey, envOf, namedByOldStores, oldRecords, originFor, otherOf, partsOf, storedKey, unapprovedName,
} from './keysModel';
import { ALL_IDS } from './keys';

export type Cells = Record<string, unknown>;

export interface Allowance {
  id: string;
  /** SCHEMA number, or a note when there is none. */
  schema: string;
  reason: string;
  accepts: (d: CellDifference, live: ReadonlyMap<string, Cells>) => boolean;
  mustHitProviders: readonly string[];
  /** `provider|path` pairs that must occur (the path of a case is its kind, and for `req` the first word of `extra` too). */
  mustHitPairs: readonly string[];
  pathOf: (d: CellDifference) => string;
}

export const pathOfCase = (d: CellDifference): string => (d.spec.kind === 'req' ? d.spec.extra.split('|')[0] : d.spec.kind);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a: unknown, b: unknown): boolean => canonicalJson(a as Cells) === canonicalJson(b as Cells);
const sorted = (list: string[]): string[] => [...new Set(list)].sort();

// ---------------------------------------------------------------- what the stores hold (the `left` cell)

export interface Left {
  approvals: string[]; array: string[]; index: string[]; indexBound: string[]; kc: string[]; kcBound: string[]; map: string[]; mapBound: string[]; secured: boolean; single: boolean;
}

/** Where the corpus is run: a working keychain, or a keychain that is down (keysDown.test.ts). Set by the test file through `setKeychain`. */
let keychainDown = false;
export function setKeychain(mode: 'up' | 'down'): void { keychainDown = mode === 'down'; }

/** The stores right after the case installed its state (before anything ran): with the approval the migration of the cell's label made (step 3.6a O5; keysModel.ts). */
export function initialLeft(subject: string, state: string, migrated = 'none'): Left {
  const parts = partsOf(state);
  const approvals = (MIGRATION_APPROVALS[migrated] ?? []).map((t) => JSON.stringify(t));
  const left: Left = { approvals, array: [], index: [], indexBound: [], kc: [], kcBound: [], map: [], mapBound: [], secured: false, single: false };
  if (parts.includes('kc')) { left.kc.push(subject); left.index.push(subject); }
  if (parts.includes('kc-noindex')) left.kc.push(subject);
  if (parts.includes('map')) left.map.push(subject);
  if (parts.includes('map-index')) { left.map.push(subject); left.index.push(subject); }
  if (parts.includes('array')) left.array.push(subject);
  if (parts.includes('single')) left.single = true;
  if (parts.includes('other')) { left.kc.push(otherOf(subject)); left.index.push(otherOf(subject)); }
  return left;
}

/** The old record 3.4 adopts for `id`; under a down keychain the account of the fake keychain is unreadable, so only the map, the array and the single field count. */
function adoptableNow(id: string, subject: string, state: string): string {
  if (!keychainDown) return adoptable(id, subject, state);
  const r = oldRecords(id, subject, state);
  return r.map ?? r.array ?? r.single ?? '';
}

/** Adopts one provider into `left` as the new code does (nothing if it has a slot, has no address, or holds no old record). */
function adoptInto(left: Left, id: string, subject: string, state: string, over: string): void {
  if (left.indexBound.some((s) => s.startsWith(`${id}@`))) return;
  const origin = originFor(id, over);
  if (origin === null || adoptableNow(id, subject, state) === '') return;
  const slot = `${id}@${origin}`;
  // the slot, and the marker the adoption leaves next to it in the same store (review C-1): `<id>@adopted`, not a slot, so never in the index
  (keychainDown ? left.mapBound : left.kcBound).push(slot, `${id}@adopted`);
  left.indexBound.push(slot);
  left.array = left.array.filter((a) => a !== id);
  if (id === 'z.ai') left.single = false;
}

function settle(left: Left): void {
  if (left.array.length === 0 && !left.single) left.secured = true;
}

function normalize(left: Left): Left {
  return { ...left, approvals: sorted(left.approvals), array: sorted(left.array), index: sorted(left.index), indexBound: sorted(left.indexBound), kc: sorted(left.kc), kcBound: sorted(left.kcBound), map: sorted(left.map), mapBound: sorted(left.mapBound) };
}

/** Which providers `loadAllApiKeys` adopts: the ones the old stores name (and the ones with a slot already are skipped by `adoptInto`). */
function loadAllLeft(subject: string, state: string, over: string, migrated: string = over): Left {
  const left = initialLeft(subject, state, migrated);
  for (const id of ALL_IDS) if (namedByOldStoresNow(id, subject, state)) adoptInto(left, id, subject, state, over);
  settle(left);
  return left;
}

function namedByOldStoresNow(id: string, subject: string, state: string): boolean {
  if (!keychainDown) return namedByOldStores(id, subject, state);
  // down: the old index and the map name a provider as before; a keychain account named by the index is unreadable, so nothing is found for it
  return namedByOldStores(id, subject, state);
}

// ---------------------------------------------------------------- the key views

/** `migrated`: the override label the cell was MIGRATED under (step 3.6a: its own, or the first label of a `switch`; a later change of the file approves nothing). */
interface Ctx { subject: string; state: string; env: string; over: string; extra: string; migrated: string }
const ctxOf = (d: Pick<CellDifference, 'spec'>): Ctx => ({
  subject: d.spec.provider, state: d.spec.state, env: d.spec.env, over: d.spec.over, extra: d.spec.extra,
  migrated: d.spec.kind === 'switch' ? d.spec.extra.split('>')[0] : d.spec.over,
});

/** `loadAllApiKeys` then the key of `id` at its own address. Under a down keychain a key behind the keychain is invisible. */
function loadedNow(id: string, c: Ctx, at?: string | null, boundTo?: string | null): string {
  const env = envKey(id, at === undefined ? originFor(id, c.over) : at, envOf(c.env, c.subject), c.migrated);
  if (env) return env;
  const bound = boundTo === undefined ? originFor(id, c.over) : boundTo;
  const origin = at === undefined ? originFor(id, c.over) : at;
  if (bound === null || origin !== bound) return '';
  return namedByOldStoresNow(id, c.subject, c.state) ? adoptableNow(id, c.subject, c.state) : '';
}
function oneNow(id: string, c: Ctx): string {
  const origin = originFor(id, c.over);
  const env = envKey(id, origin, envOf(c.env, c.subject), c.migrated);
  if (env) return env;
  return origin === null ? '' : adoptableNow(id, c.subject, c.state);
}

/** The id shape a command can hold (the loader's), written out here: the no-address sentence names `codeep provider set-url <id>` only for such an id (step 3.5c3b L6). */
const PASTABLE_ID_SHAPE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
/** The no-address refusal of a `set` (step 3.5c3b L6, critic N5), in the corpus's form (`throw: ` and the first 160 characters of the message, keys.ts). */
const NO_ADDRESS_TEXT = (id: string): string => {
  const how = PASTABLE_ID_SHAPE.test(id) ? `Change it with: codeep provider set-url ${id} "<address>"` : 'Change its address in providers.json.';
  return `throw: ${`The key was not saved: ${id} has no valid address to bind it to. ${how}`.slice(0, 160)}`;
};
const NO_KEY_TEXT = 'throw: API key not configured';

/**
 * The ending of a request that has no key (step 3.5a N4), as the spec words it, in the corpus's own form (`throw: ` and the first 160 characters of the message):
 *   a variable of the provider is set, not empty and not approved at the origin the request goes to  ->  the sentence that names it and the command (3.4 said
 *   only "API key not configured": review D-1); otherwise the plain sentence. The sentence for "a key is stored for ANOTHER origin" cannot occur in a `req` case (a load
 *   binds a 3.x key to the origin the provider sends to at that moment, so a slot for another origin does not exist); if it ever did, no allowance would accept it.
 */
export function noKeyText(id: string, origin: string | null, env: Record<string, string>, migrated = 'none'): string {
  const name = unapprovedName(id, origin, env, migrated);
  if (name === '' || origin === null) return NO_KEY_TEXT;
  return `throw: ${`${name} is set but is not approved for ${origin}. Approve it with \`codeep keys approve ${id} ${origin} ${name}\`, or run /login to store a key for this address.`.slice(0, 160)}`;
}

/** The origin the request for (provider, stored protocol) goes to in the `target` and `switch` kinds: the address of the entry, else the stand-in address of the corpus. */
function targetOrigin(id: string, stored: string, over: string): string {
  if (!hasEntry(id, stored)) return 'https://x.example.test';
  if (stored === 'openai') return originFor(id, over) ?? 'https://x.example.test';
  return originFor(id, 'none') ?? 'https://x.example.test';
}

/** Providers that need no key: the request goes out without an auth header when there is none (SCHEMA 21 #12). */
const KEYLESS_OK = ['ollama', 'custom'];

/** `old` with the key of its auth headers replaced by `now` (dropped when `now` is empty). Null when the old cells hold something else than a key there. */
function swapAuth(auth: unknown, oldKey: string, newKey: string): Record<string, string> | null {
  if (!isRecord(auth)) return null;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(auth)) {
    if (typeof value !== 'string') return null;
    if (oldKey === '' || !value.includes(oldKey)) return null;
    if (newKey !== '') out[name] = value.split(oldKey).join(newKey);
  }
  return out;
}

/** Whether `auth` is a single auth header that carries exactly `key` (Bearer or bare): what a request with a key that 3.14.0 did not have looks like. */
const carriesKey = (auth: unknown, key: string): boolean => {
  if (!isRecord(auth)) return false;
  const entries = Object.entries(auth);
  return entries.length === 1 && ['authorization', 'x-api-key'].includes(entries[0][0]) && (entries[0][1] === key || entries[0][1] === `Bearer ${key}`);
};

const keyOfAuth = (auth: unknown): string => {
  if (!isRecord(auth)) return '';
  const value = Object.values(auth)[0];
  return typeof value === 'string' ? value.replace(/^Bearer /, '') : '';
};

/** The cells the rules predict for the whole case, or null when the case is not one the model covers. */
export function expectedCells(d: Pick<CellDifference, 'spec' | 'oldCells' | 'newCells'>): Cells | null {
  const c = ctxOf(d);
  const old = d.oldCells;
  const kind = d.spec.kind;
  const ids = ALL_IDS;
  switch (kind) {
    case 'load': {
      const cache: Record<string, string> = {};
      for (const id of ids) { const k = loadedNow(id, c); if (k) cache[id] = k; }
      return { ended: 'ok', cache, left: normalize(loadAllLeft(c.subject, c.state, c.over)) };
    }
    case 'one': {
      const left = initialLeft(c.subject, c.state, c.migrated);
      const key = oneNow(c.subject, c);
      // every load is an adoption point, also one that an approved environment variable answers (review C-1)
      adoptInto(left, c.subject, c.subject, c.state, c.over); settle(left);
      // the other providers: only what the environment says (their stored keys are not loaded)
      const others: Record<string, string> = {};
      for (const id of ids) {
        if (id === c.subject) continue;
        const k = envKey(id, originFor(id, c.over), envOf(c.env, c.subject), c.migrated);
        if (k) others[id] = k;
      }
      return { ret: key, get: key, others, left: normalize(left) };
    }
    case 'stored': {
      const left = initialLeft(c.subject, c.state, c.migrated);
      adoptInto(left, c.subject, c.subject, c.state, c.over); settle(left);
      return { stored: originFor(c.subject, c.over) === null ? '' : (keychainDown ? adoptableNow(c.subject, c.subject, c.state) : storedKey(c.subject, c.subject, c.state, c.over)), env: envKey(c.subject, originFor(c.subject, c.over), envOf(c.env, c.subject), c.migrated), left: normalize(left) };
    }
    case 'list': {
      const left = loadAllLeft(c.subject, c.state, c.over);
      const configured = [...new Set([...left.indexBound.map((s) => s.split('@')[0]), ...left.index])];
      return { configured, is: Boolean(loadedNow(c.subject, c)), isAsync: Boolean(oneNow(c.subject, c)) };
    }
    case 'target': {
      const stored = c.extra;
      const at = targetOrigin(c.subject, stored, c.over);
      const key = loadedNow(c.subject, c, at, originFor(c.subject, c.over));
      const ret = old.ret;
      if (!isRecord(ret)) return null;
      const oldKey = typeof ret.key === 'string' ? ret.key : '';
      const next = clone(ret);
      next.key = key;
      let auth: unknown;
      if (oldKey === '' && key !== '') {
        // a key 3.14.0 did not find (a plaintext key outside the index while the keychain is down): the header it implies is the one the entry asks for
        const liveRet = isRecord((d as CellDifference).newCells.ret) ? ((d as CellDifference).newCells.ret as Record<string, unknown>) : null;
        // (Ollama carries the key in the snapshot but sends none: `auth: none`)
        if (!liveRet || !(c.subject === 'ollama' ? same(liveRet.auth, {}) : carriesKey(liveRet.auth, key))) return null;
        auth = liveRet.auth;
      } else {
        auth = oldKey === '' ? ret.auth : swapAuth(ret.auth, oldKey, key);
      }
      if (auth === null) return null;
      next.auth = auth;
      return { ret: next };
    }
    case 'req': {
      const requests = Array.isArray(old.requests) ? (old.requests as Record<string, unknown>[]) : [];
      const [path, stored] = c.extra.split('|');
      // the key check of the key check (`validate`) signs a CANDIDATE key: no stored key and no variable is involved
      if (path === 'validate') return clone(old);
      const first = requests[0];
      const required = !KEYLESS_OK.includes(c.subject);
      // where the request goes: the address of the entry (the same address 3.14.0 used); a provider with no entry for the stored protocol has none
      const at = hasEntry(c.subject, stored) ? (stored === 'openai' ? originFor(c.subject, c.over) : originFor(c.subject, 'none')) : null;
      const key = loadedNow(c.subject, c, at, originFor(c.subject, c.over));
      const oldKey = first ? keyOfAuth(first.auth) : '';
      const next = clone(old);
      if (first && oldKey === key) return next;
      if (!first && key !== '' && at !== null) {
        // a key 3.14.0 did not find (a plaintext key outside the index while the keychain is down): the request now goes out, to the entry's own address, with that key and no other
        const sent = Array.isArray(d.newCells.requests) ? (d.newCells.requests as Record<string, unknown>[]) : [];
        const ok = sent.length > 0 && sent.every((r) => typeof r.url === 'string' && r.url.startsWith(`${at}/`) && carriesKey(r.auth, key));
        return ok ? { ...clone(old), ended: 'ok', requests: clone(sent) } : null;
      }
      if (!first) {
        // 3.14.0 refused for the address (chat: "does not support"); the new key check answers first: no address, no key
        if (key === '' && required && path === 'chat' && at === null && typeof old.ended === 'string' && old.ended.includes('does not support')) { next.ended = noKeyText(c.subject, at, envOf(c.env, c.subject), c.migrated); return next; }
        return null;
      }
      if (key === '' && required) {
        next.requests = [];
        // the planner swallows the refusal (it falls back to a single task), so its call still ends `ok`, without a request
        if (path !== 'planner') next.ended = noKeyText(c.subject, at, envOf(c.env, c.subject), c.migrated);
        return next;
      }
      const liveRequests = Array.isArray(d.newCells.requests) ? (d.newCells.requests as Record<string, unknown>[]) : [];
      for (const [i, r] of (next.requests as Record<string, unknown>[]).entries()) {
        let auth: unknown;
        if (key === '') auth = {};
        else if (oldKey === '') auth = liveRequests[i] && carriesKey(liveRequests[i].auth, key) ? liveRequests[i].auth : null; // the key 3.14.0 did not find, now sent
        else auth = swapAuth(r.auth, oldKey, key);
        if (auth === null) return null;
        r.auth = auth;
      }
      return next;
    }
    case 'switch': {
      const [from, to] = c.extra.split('>');
      const bound = originFor(c.subject, from);
      const keyAt = (over: string): string => loadedNow(c.subject, { ...c, over: from }, targetOrigin(c.subject, 'openai', over), bound);
      const view = (viewName: string, oldView: unknown, key: string): unknown => {
        if (!isRecord(oldView)) return null;
        const next = clone(oldView);
        const oldKey = typeof oldView.key === 'string' ? oldView.key : '';
        next.key = key;
        if (oldKey === key) return next;
        let auth: unknown;
        if (oldKey === '' && key !== '') {
          const liveView = (d.newCells as Cells)[viewName];
          if (!isRecord(liveView) || !carriesKey(liveView.auth, key)) return null;
          auth = liveView.auth;
        } else {
          auth = oldKey === '' ? oldView.auth : swapAuth(oldView.auth, oldKey, key);
        }
        if (auth === null) return null;
        next.auth = auth;
        return next;
      };
      const before = view('before', old.before, keyAt(from));
      const sameProcess = view('sameProcess', old.sameProcess, keyAt(to));
      const restarted = view('restarted', old.restarted, keyAt(to));
      if (before === null || sameProcess === null || restarted === null) return null;
      return { before, sameProcess, restarted, left: normalize(loadAllLeft(c.subject, c.state, from, from)) };
    }
    case 'set': {
      const origin = originFor(c.subject, c.over);
      const left = initialLeft(c.subject, c.state, c.migrated);
      const restartedLeft = initialLeft(c.subject, c.state, c.migrated);
      if (origin !== null) {
        const slot = `${c.subject}@${origin}`;
        (keychainDown ? left.mapBound : left.kcBound).push(slot);
        left.indexBound.push(slot);
        left.secured = true;
        (keychainDown ? restartedLeft.mapBound : restartedLeft.kcBound).push(slot);
        restartedLeft.indexBound.push(slot);
      }
      // after a restart: this provider's new key, and every other provider the old stores name, adopted at its address
      const restarted: Record<string, string> = {};
      if (origin !== null) restarted[c.subject] = `new-${c.subject}`;
      for (const id of ids) {
        if (id === c.subject) continue;
        const k = loadedNow(id, c);
        if (k) restarted[id] = k;
      }
      return { ended: origin === null ? NO_ADDRESS_TEXT(c.subject) : 'ok', get: origin === null ? '' : `new-${c.subject}`, left: normalize(left), restarted };
    }
    case 'clear': {
      const left = loadAllLeft(c.subject, c.state, c.over);
      const id = c.subject;
      left.kc = left.kc.filter((x) => x !== id);
      left.map = left.map.filter((x) => x !== id);
      left.index = left.index.filter((x) => x !== id);
      left.array = left.array.filter((x) => x !== id);
      if (id === 'z.ai') left.single = false;
      left.kcBound = left.kcBound.filter((x) => !x.startsWith(`${id}@`));
      left.mapBound = left.mapBound.filter((x) => !x.startsWith(`${id}@`));
      left.indexBound = left.indexBound.filter((x) => !x.startsWith(`${id}@`));
      const others: Record<string, string> = {};
      for (const other of ids) { if (other === id) continue; const k = loadedNow(other, c); if (k) others[other] = k; }
      return { ret: true, get: '', others, left: normalize(left), restarted: others, restartedOne: '' };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- causes

/** The family of a changed field: what part of the case it belongs to. */
export function familyOf(field: string): 'left' | 'configured' | 'key' | 'other' {
  if (field.startsWith('left')) return 'left';
  if (field.startsWith('configured')) return 'configured';
  if (/^(cache|others|get|ret|stored|env|is|isAsync|restarted|restartedOne|before|sameProcess|ended|requests|rate)(\.|\[|$)/.test(field)) return 'key';
  return 'other';
}

const looksEnv = (v: unknown): boolean => typeof v === 'string' && v.replace(/^Bearer /, '').startsWith('env-');
const looksStored = (v: unknown): boolean => typeof v === 'string' && /^(kc|map|arr|single|new)-/.test(v.replace(/^Bearer /, ''));
const isMarker = (v: unknown): boolean => v === '{}' || v === '[]' || v === '<absent>';
const bare = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/^Bearer /, '') : v);

/** Why one key value changed: decided from the old and the new value and the provider. Null for a marker (an empty or missing container) and for what is not a key. */
export function causeOfValue(spec: { provider: string }, oldValue: unknown, newValue: unknown): string | null {
  if (isMarker(oldValue) && isMarker(newValue)) return null;
  const o = bare(oldValue);
  const n = bare(newValue);
  if (looksEnv(o) && !looksEnv(n)) return '10-env-not-approved';
  if (looksEnv(n)) return '10-env-first';
  if (looksStored(o) && looksStored(n)) return '7-adoption-order';
  if (looksStored(o) && (isMarker(n) || n === '' || n === false)) return CATALOGUE.includes(spec.provider) ? '16-bound-to-origin' : '1-no-address-no-key';
  if (isMarker(o) && looksStored(n)) return null;
  return null;
}

/** Precedence when one case has more than one cause: the first of these claims every key difference of the case. */
const PRECEDENCE = ['10-env-not-approved', '10-env-first', '7-adoption-order', '16-bound-to-origin', '1-no-address-no-key'];

/** The one cause of the key differences of a case (the model has already shown the live case is what the rules predict). */
export function causeOfCase(d: Pick<CellDifference, 'spec' | 'oldCells' | 'newCells'>): string | null {
  const a = flatten(d.oldCells);
  const b = flatten(d.newCells);
  const found = new Set<string>();
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (familyOf(field) !== 'key' || a[field] === b[field]) continue;
    const cause = causeOfValue(d.spec, a[field] ?? '<absent>', b[field] ?? '<absent>');
    if (cause) found.add(cause);
  }
  const first = PRECEDENCE.find((c) => found.has(c));
  if (first) return first;
  // only structure moved (a container became empty or non-empty), or a refusal: read it from the cells
  if (Object.values(b).some(looksEnv) && !Object.values(a).some(looksEnv)) return '10-env-first';
  return CATALOGUE.includes(d.spec.provider) ? '16-bound-to-origin' : '1-no-address-no-key';
}

function accepts(id: string) {
  return (d: CellDifference, live: ReadonlyMap<string, Cells>): boolean => {
    const fam = familyOf(d.field);
    const cells = live.get(d.key);
    if (!cells) return false;
    const expected = expectedCells(d);
    if (expected === null || !same(cells, expected)) return false;
    if (fam === 'left' || fam === 'configured') return id === '6-bound-records';
    if (fam === 'key') return id !== '6-bound-records' && causeOfCase(d) === id;
    return false;
  };
}

const PROVIDERS_ENV = ['openai', 'z.ai'];
export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '10-env-not-approved', schema: '21 #10', accepts: accepts('10-env-not-approved'),
    reason: 'An environment variable is read only for an approved triple (provider id, origin, variable), SCHEMA 16.3: at an address of `openai` the migration did not approve (step 3.6a O5 approves the proxy of the OPENAI_BASE_URL it carried, so a migrated case reads it as 3.x did), the variable is NOT read: the address of the file changed after the migration (a switch), and the approval does not follow it',
    mustHitProviders: ['openai'], mustHitPairs: ['openai|switch'], pathOf: pathOfCase,
  },
  {
    id: '10-env-first', schema: '21 #10', accepts: accepts('10-env-first'),
    reason: 'One order, environment first (SCHEMA 16.1): ZHIPUAI_API_KEY is above a stored key for z.ai in loadAllApiKeys (3.x ranked it below there and above in loadApiKey), and an approved variable is visible without a load',
    mustHitProviders: PROVIDERS_ENV.slice(1), mustHitPairs: ['z.ai|load'], pathOf: pathOfCase,
  },
  {
    id: '16-bound-to-origin', schema: '16.1 P2', accepts: accepts('16-bound-to-origin'),
    reason: 'A stored key is sent only to the origin it is bound to: a key loaded under one address is not found under another, and not under an address the provider does not offer',
    mustHitProviders: ['openai', 'custom'], mustHitPairs: ['openai|switch', 'custom|switch'], pathOf: pathOfCase,
  },
  {
    id: '1-no-address-no-key', schema: '21 #15 (L1, L7)', accepts: accepts('1-no-address-no-key'),
    reason: 'A provider with no address (an unknown id, other capitals, a name of Object.prototype) has no origin: no slot, no key, nothing stored (3.x stored and returned a key for any name)',
    mustHitProviders: ['constructor', 'no-such-provider'], mustHitPairs: ['constructor|load', 'no-such-provider|set'], pathOf: pathOfCase,
  },
  {
    id: '7-adoption-order', schema: 'L7', accepts: accepts('7-adoption-order'),
    reason: 'A 3.x record is adopted in one order (keychain account, plaintext map, legacy array, legacy single field); 3.x let the order of its own writes decide',
    mustHitProviders: ['openai'], mustHitPairs: ['openai|load'], pathOf: pathOfCase,
  },
  {
    id: '6-bound-records', schema: '16.2 (L6, L7)', accepts: accepts('6-bound-records'),
    reason: 'After a load the stores hold a bound record (api-key-<id>@<origin>, or apiKeys["<id>@<origin>"]) and the index `configuredProviders` next to the 3.x records, which are neither deleted nor re-written',
    mustHitProviders: ['openai', 'z.ai'], mustHitPairs: ['openai|load', 'z.ai|load', 'openai|one'], pathOf: pathOfCase,
  },
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one: the test reports both). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
