/**
 * `/login` and `/logout` (Codeep 4.0, phase 3, step 3.5c3b; SCHEMA 3, 16; the A-1 criterion of step 3.5b1).
 *
 *   /login    one item per provider of the registry, in its display order. Each item carries where a key for it is bound (`keyOrigin`, keyOriginOf when the panel
 *             opens), whether it needs one (`noApiKey`: the auth of the entry in use, authModeFor with the stored protocol for the provider in use), whether the key
 *             is optional (`keyOptional`, auth `bearer-optional` only) and, for a provider /login refuses, why (`refusal`: it cannot be selected, or it has no
 *             address). The panel draws the address under its title in both steps (components/LoginPanel.ts). Enter on a provider runs `loginWith` in the
 *             provider queue of /provider (commands/providerMenu.ts), which reads the address again before anything changes.
 *   /logout   the providers with a key (stored, or from an approved environment variable), as in 3.14.0; after the removal it says which variable still gives a
 *             provider its key, keeps the provider in use that still has one, and has a sentence for every branch.
 *
 * Neither command changes the provider while a run is going (step 3.5c1 O6, the rule of /provider), and every change goes through the same queue as /provider. A
 * sentence names the provider by its name, never by its id; the id appears only inside a command to paste. A sentence that can be longer than the status bar
 * holds (72 characters at 80 columns behind the --yolo badge, with the longest built-in name) goes into the chat as a system message, which is shown whole: tell()
 * always, and since step 3.5c4b B1 say() (commands/say.ts) for the notify calls whose length depends on a name, a path or a message, by their width in cells. A
 * system message is kept in the local session file and is not synced, but /compact puts it into the summary prompt it sends to the provider in use (review C-3);
 * so it holds names and origins only: a variable's NAME, never a value, a key or a token.
 * No provider id is written in this file.
 */
import {
  approvedEnvVariable, clearApiKey, config, getApiKey, getCurrentProvider, getSyncToken, isKeySyncEnabled, keychainInUse, keyOriginOf,
  revocableEnvApproval, setApiKey, storedKeyOrigins,
} from '../../config/index';
import { KeyNotStoredError } from '../../config/configStore';
import { ENV_NAME, PASTABLE_ID, shownName } from '../../config/keyApproval';
import { isPlainOrigin } from '../../config/keyOrigin';
import { EMPTY_KEY_SENTENCE } from '../../config/keyStore';
import { emptyRegistrySentence } from '../../config/providerFile';
import { defaultStoredProtocol, listProviders, providerInfo } from '../../config/providerRegistry';
import { authModeFor, keyRequired } from '../../config/providerRequest';
import { safeText } from '../../providers/index';
import type { AppCommandContext } from '../commands';
import type { LoginProvider } from '../handlers';
import { currentWithoutWriting } from './providerMenu';
import {
  KEY_WRITE_PENDING, KeyWriteUnavailable, hasPendingProviderKeyWrite, keyChangeAvailable, openProviderPanel, providerSelection, queueProviderChange,
  readProviderKey, refreshForChange, refreshWhileIdle, runIsGoing, stillSelected, writeProviderKey,
} from './providerCommandState';
import type { ProviderSelection } from './providerCommandState';
import { say } from './say';

/** A /login item: what the panel draws and what its keys branch on (step 3.5c3b L1). */
export type LoginItem = LoginProvider & { description: string };

const SWITCHED = ' Switched to it.';

/** The sentences of /login (step 3.5c3b L1-L5). */
export const LOGIN_TEXT = {
  /** L1.1, the words of /provider. */
  unusable: (name: string, why: string): string => `${name} cannot be selected: ${why}.`,
  /** L1.2 (critic N5): the command when the id can be pasted, else the file. */
  noAddress: (name: string, id: string): string => (PASTABLE_ID.test(id)
    ? `${name} has no address a key can be bound to. Change it with: codeep provider set-url ${id} "<address>"`
    : `${name} has no address a key can be bound to. Change its address in providers.json.`),
  /** L3 (Q6). */
  changed: (name: string): string => `The address of ${name} changed while /login was open. Nothing was saved; run /login again.`,
  selectionChanged: 'The providers or selection changed while /login was open. Run /login again.',
  /** The key is saved, but a run started or the selection changed meanwhile: say only what is certain. */
  savedFor: (name: string, origin: string): string => `The key for ${name} is saved for ${origin}.`,
  /** L4, auth `none`. */
  noKeyNeeded: (name: string, switched: boolean): string => `${name} needs no API key.${switched ? SWITCHED : ''}`,
  /** L4, `bearer-optional` with an empty Enter and a key stored for the origin. */
  keyStays: (name: string, origin: string, switched: boolean): string => `${name}: no new key stored; the key stored for ${safeText(origin, 200)} stays.${switched ? SWITCHED : ''}`,
  /** L4, `bearer-optional` with an empty Enter, no key stored and no approved variable that gives one. */
  noKey: (name: string, origin: string, switched: boolean): string => `${name}: no key stored; requests to ${safeText(origin, 200)} go without one.${switched ? SWITCHED : ''}`,
  /** L4 with L5 (review C-1): `bearer-optional`, an empty Enter, nothing stored, and an approved variable gives the key (the words of LOGOUT_TEXT.nothingStored). */
  envGives: (name: string, variable: string, switched: boolean): string => `Nothing is stored for ${name}; ${shownName(variable)} gives it its key.${switched ? SWITCHED : ''}`,
  /** L5 (critic F6 b): after a key was stored. */
  envFirst: (variable: string): string => `${shownName(variable)} in the environment is used before the stored key while it is set.`,
  /** L6: the switch was refused after all (the registry cannot select it). */
  couldNotSwitch: (name: string): string => `Could not switch to ${name}: the CLI cannot use that provider. Nothing was saved.`,
} as const;

/** The sentences of /logout (step 3.5c3b L0, L5). */
export const LOGOUT_TEXT = {
  changed: 'The providers or selection changed. Reopen /logout to continue.',
  runGoing: (name: string): string => `${name} is in use by the run that is going: try /logout again when it has finished.`,
  nothingStored: (name: string, variable: string): string => `Nothing is stored for ${name}; ${shownName(variable)} gives it its key.`,
  variableStays: (name: string, variable: string, revoke: string | null): string =>
    `${shownName(variable)} still gives ${name} a key: Codeep reads it from the environment it was started with. Unset it and start Codeep again to log out fully.${revoke === null ? '' : ` Or run: ${revoke}`}`,
  kept: (names: string): string => `Could not remove the stored key for ${names} — still logged in. Delete the "codeep" item from your system keychain, then run /logout again.`,
  /** The keychain cannot be read in this session, so a key it may still hold cannot be checked, let alone removed from here. */
  keptNoKeychain: (names: string): string =>
    `Could not confirm that the stored key for ${names} is gone: the system keychain is not available in this session. Still logged in; run /logout again where the keychain works.`,
  stays: (name: string): string => `${name} stays the provider in use, without a key: no other provider with a key can be used. Use /login or /provider to choose one.`,
} as const;

/** The provider as a sentence names it: its display-safe name, or the id through safeText when the registry does not hold it. */
const nameOf = (id: string): string => providerInfo(id)?.name ?? safeText(id, 60);

/**
 * A sentence that can be longer than the status bar: into the chat, whole (a system message is not synced; /compact sends it to the provider in use: names only).
 * ALWAYS the chat, never say() (step 3.5c4b B1, critic F14): the App has one toast slot, and these sentences follow a toast ("Logged out from ...", "Logged in
 * successfully") that a second toast would replace.
 */
const tell = (ctx: AppCommandContext, content: string): void => { ctx.app.addMessage({ role: 'system', content }); };

/** Why /login refuses the provider, in this order (an unusable provider has no address either): it cannot be selected; it has no address a key can be bound to. */
export function refusalOf(id: string, origin: string | null): string | null {
  const info = providerInfo(id);
  const name = info?.name ?? safeText(id, 60);
  if (info !== null && info.unusable !== null) return LOGIN_TEXT.unusable(name, info.unusable);
  if (origin === null) return LOGIN_TEXT.noAddress(name, id);
  return null;
}

/**
 * The /login items (L1). The auth is the entry in use: the stored protocol for the provider in use (read with config.get, never getCurrentProvider, which may write
 * a fallback provider), the one it starts on for every other. `keyOptional` and `refusal` are there only when they hold, so an item of a provider that takes a key
 * and is not refused has exactly the fields it had plus `keyOrigin`.
 */
export function loginItems(): LoginItem[] {
  const stored = config.get('provider');
  const protocol = config.get('protocol');
  return listProviders().map((p) => {
    const auth = authModeFor(p.id, p.id === stored ? protocol : undefined);
    const keyOrigin = keyOriginOf(p.id);
    const refusal = refusalOf(p.id, keyOrigin);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      subscribeUrl: p.keyUrl,
      noApiKey: !keyRequired(auth),
      ...(auth === 'bearer-optional' ? { keyOptional: true } : {}),
      keyOrigin,
      ...(refusal === null ? {} : { refusal }),
    };
  });
}

/**
 * Whether `codeep account push` uploads keys from this machine at all (review C-2, C-4): key sync to the cloud is on (isKeySyncEnabled: CODEEP_NO_KEY_SYNC wins) and the
 * machine is linked (a sync token). Nothing uploads a key by itself: push is the one caller of the upload, and it uploads only a key bound to the origin of the
 * provider's built-in template (components/LoginPanel.ts asks that per item).
 */
export const keysPushed = (): boolean => isKeySyncEnabled() && getSyncToken() !== '';

/** `/login`. An empty registry gets the sentence of the source instead of an empty panel. */
export function loginCommand(ctx: AppCommandContext): Promise<void> {
  return openProviderPanel(ctx, () => showLogin(ctx));
}

function showLogin(ctx: AppCommandContext): void {
  if (listProviders().length === 0) {
    say(ctx, emptyRegistrySentence());
    return;
  }
  const opened = providerSelection();
  const items = loginItems();
  ctx.app.showLogin(items, async (result) => {
    if (!result) return;
    await queueProviderChange(() => loginWith(result, items, opened, ctx));
  }, keysPushed);
}

/**
 * Writes the choice of another provider as setProvider writes it (the provider, its default model, the protocol it starts on), WITHOUT setProvider's background key
 * load: the caller (/login, the switch of /logout) loaded the key of the new origin first (O5 of 3.5c1), and a background load still running when /login stores a new
 * key could put the OLD key back into the cache after it. Return the intended selection, not a new snapshot that might accept an unrelated change.
 */
function switchTo(id: string, before: ProviderSelection): ProviderSelection | null {
  const info = providerInfo(id);
  const protocol = defaultStoredProtocol(id);
  if (info === null || protocol === undefined) return null;
  config.set('provider', id);
  config.set('model', info.defaultModel);
  config.set('protocol', protocol);
  return { ...before, provider: id, model: info.defaultModel, protocol };
}

/** Enter on a /login item, in the provider queue: L3 (the address again), L0 (a run), the switch, then the key (or none). Never throws. */
async function loginWith(result: { providerId: string; apiKey: string }, items: readonly LoginItem[], opened: ProviderSelection, ctx: AppCommandContext): Promise<void> {
  if (!await refreshForChange(ctx)) return;
  const id = result.providerId;
  const item = items.find((i) => i.id === id);
  if (!item) { tell(ctx, LOGIN_TEXT.selectionChanged); return; }
  const { name, keyOrigin: bound } = item;
  const matches = (expected: ProviderSelection): boolean => {
    if (keyOriginOf(id) !== bound) { tell(ctx, LOGIN_TEXT.changed(name)); return false; }
    if (!stillSelected(expected)) { tell(ctx, LOGIN_TEXT.selectionChanged); return false; }
    return true;
  };
  if (!matches(opened) || !keyChangeAvailable(id, ctx)) return;
  if (item.refusal || bound == null) { tell(ctx, item.refusal ?? LOGIN_TEXT.noAddress(name, id)); return; }
  const none = item.noApiKey === true && item.keyOptional !== true;
  if (result.apiKey === '' && !none && item.keyOptional !== true) { ctx.app.notify(EMPTY_KEY_SENTENCE); return; }
  const switching = opened.provider !== id;
  const optionalEmpty = !none && result.apiKey === '';
  if (switching && await readProviderKey(id, bound, ctx) === null) return;
  const kept = optionalEmpty && await readProviderKey(id, bound, ctx, true);
  if (kept === null) return;
  if ((switching || optionalEmpty) && (!await refreshForChange(ctx) || !matches(opened))) return;
  let expected = opened;
  if (switching) {
    const next = switchTo(id, opened);
    if (!next) { say(ctx, LOGIN_TEXT.couldNotSwitch(name)); return; }
    expected = next;
    if (!matches(expected)) return;
  }
  ctx.providerSelected?.(id, expected.protocol);
  if (none) {
    say(ctx, LOGIN_TEXT.noKeyNeeded(name, switching)); // nothing is stored (L4)
    return;
  }
  if (result.apiKey === '') {
    // bearer-optional, an empty Enter: nothing is stored, a stored key is never overwritten (L4, Q7); an approved variable that answers first is named (L5, review C-1)
    const variable = approvedEnvVariable(id, bound);
    if (kept) {
      tell(ctx, LOGIN_TEXT.keyStays(name, bound, switching));
      if (variable !== null) tell(ctx, LOGIN_TEXT.envFirst(variable));
    } else {
      tell(ctx, variable !== null ? LOGIN_TEXT.envGives(name, variable, switching) : LOGIN_TEXT.noKey(name, bound, switching));
    }
    return;
  }
  // Never derive the slot from the registry a second time: only the origin shown in the panel is authorized.
  let failure: string | undefined;
  try {
    await writeProviderKey(id, () => setApiKey(result.apiKey, id, bound));
  } catch (error) {
    if (error instanceof KeyWriteUnavailable) {
      tell(ctx, `${error.timedOut ? `Keychain save for ${name} timed out; the key may still be saved.` : 'No new key save started.'} ${KEY_WRITE_PENDING}`);
      return;
    }
    failure = error instanceof KeyNotStoredError ? error.message : 'Could not save the API key (secure storage unavailable).';
  }
  // The outcome of the save is always said, whatever happened during the keychain call: silence after a failure reads as a saved key.
  // Off the normal path it goes to the chat, because the toast slot belongs to the run (or to the refresh that failed).
  const settled = await refreshWhileIdle(ctx) && stillSelected(expected);
  if (failure) { if (settled) say(ctx, failure); else tell(ctx, failure); return; }
  if (!settled) { tell(ctx, LOGIN_TEXT.savedFor(name, bound)); return; }
  ctx.app.notify('Logged in successfully');
  const variable = approvedEnvVariable(id, bound);
  if (variable !== null) tell(ctx, LOGIN_TEXT.envFirst(variable));
}

type LogoutItem = { id: string; name: string; isCurrent: boolean };

/** `/logout`. */
export function logoutCommand(ctx: AppCommandContext): Promise<void> {
  return openProviderPanel(ctx, () => showLogout(ctx));
}

function showLogout(ctx: AppCommandContext): void {
  const providers = listProviders();
  if (providers.length === 0) {
    say(ctx, emptyRegistrySentence());
    return;
  }
  // outside a run the fallback of getCurrentProvider may write, as in 3.14.0 (the identity corpus records it); during a run nothing is written (as /provider)
  const currentId = runIsGoing(ctx) ? currentWithoutWriting() : getCurrentProvider().id;
  const configured: LogoutItem[] = providers
    .filter((p) => hasPendingProviderKeyWrite(p.id) || !!getApiKey(p.id, keyOriginOf(p.id)) || storedKeyOrigins(p.id).length > 0)
    .map((p) => ({ id: p.id, name: p.name, isCurrent: p.id === currentId }));
  if (configured.length === 0) { ctx.app.notify('No providers configured'); return; }
  const opened = providerSelection();
  ctx.app.showLogoutPicker(configured, async (result) => {
    if (result === null) return;
    await queueProviderChange(() => logoutWith(result, configured, opened, ctx));
  });
}

/** The command that ends a LISTED approval, when every part of it can be pasted; null for an automatic or session approval, or a part that cannot be pasted. */
function revokeCommand(id: string, origin: string | null, variable: string): string | null {
  if (origin === null || !revocableEnvApproval(id, origin, variable)) return null;
  // a host the URL parser keeps can hold ; { } $ ( ) (keyOrigin.ts): such a line is never offered for pasting (review E-1); ENV_NAME repeats what an approval needs
  if (!PASTABLE_ID.test(id) || !isPlainOrigin(origin) || !ENV_NAME.test(variable)) return null;
  return `codeep keys revoke ${id} ${origin} ${variable}`;
}

/** The pick of /logout, in the provider queue. Never throws. */
async function logoutWith(result: string, configured: readonly LogoutItem[], opened: ProviderSelection, ctx: AppCommandContext): Promise<void> {
  const targets = result === 'all' ? configured : configured.filter((p) => p.id === result);
  const current = currentWithoutWriting();
  // Preserve the more specific refusal for the provider in use.
  if (runIsGoing(ctx) && targets.some((p) => p.id === current)) {
    tell(ctx, LOGOUT_TEXT.runGoing(nameOf(current)));
    return;
  }
  const revalidate = async (): Promise<boolean> => {
    if (!await refreshForChange(ctx)) return false;
    if (stillSelected(opened)) return true;
    tell(ctx, LOGOUT_TEXT.changed);
    return false;
  };
  if (!await revalidate()) return;
  const removed: LogoutItem[] = [];
  const kept: string[] = [];
  const envOnly: string[] = [];
  const envSentences: string[] = [];
  let currentKeepsKey = false;
  /** A run or another change stopped the logout part way: what was already done (or refused) is still said. */
  let stopped = false;
  // Awaited one by one: reporting "Logged out" before the keychain
  // answered is how a refused delete used to pass for a logout.
  for (const p of targets) {
    if (!keyChangeAvailable(p.id, ctx)) { stopped = true; break; }
    const origin = keyOriginOf(p.id);
    const variable = approvedEnvVariable(p.id, origin);
    // what was stored is read before it goes, and only when a variable answers (the sentence differs); a store that cannot be read stored nothing we can name
    let stored = storedKeyOrigins(p.id).length > 0;
    if (variable !== null && !stored) {
      const key = await readProviderKey(p.id, origin, ctx, true);
      if (key === null) { stopped = true; break; }
      stored = key;
      if (!await revalidate()) { stopped = true; break; }
    }
    let cleared: boolean;
    try { cleared = await writeProviderKey(p.id, () => clearApiKey(p.id)); }
    catch (error) {
      if (error instanceof KeyWriteUnavailable) {
        tell(ctx, `${error.timedOut ? `Keychain deletion for ${p.name} timed out; its keys may still be removed.` : 'No new key deletion started.'} ${KEY_WRITE_PENDING}`);
        stopped = true;
        break;
      }
      cleared = false;
    }
    if (!cleared) kept.push(p.name);
    else removed.push(p);
    if (cleared && variable !== null && p.id === current) currentKeepsKey = true;
    if (!cleared || variable === null) {
      // no variable to name
    } else if (stored) {
      envSentences.push(LOGOUT_TEXT.variableStays(p.name, variable, revokeCommand(p.id, origin, variable)));
    } else {
      envOnly.push(p.id);
      envSentences.push(LOGOUT_TEXT.nothingStored(p.name, variable));
    }
    if (!await revalidate()) { stopped = true; break; }
  }

  // revalidate() has just used the toast slot, so a stopped logout reports in the chat
  const report = stopped ? tell : say;
  if (kept.length > 0) {
    const keychainWorks = await keychainInUse().catch(() => true);
    report(ctx, (keychainWorks ? LOGOUT_TEXT.kept : LOGOUT_TEXT.keptNoKeychain)(kept.join(', ')));
  }
  if (removed.length === 0) return;
  const loggedOut = removed.filter((p) => !envOnly.includes(p.id));
  if (loggedOut.length > 0) {
    if (!stopped && result === 'all' && kept.length === 0 && envOnly.length === 0) {
      ctx.app.notify('Logged out from all providers. Use /login to sign in.');
    } else {
      report(ctx, `Logged out from ${loggedOut.map((p) => p.name).join(', ')}`);
    }
  }
  for (const sentence of envSentences) tell(ctx, sentence);
  if (stopped) return; // the selection cannot be changed now
  // Q8: the provider in use stays while an approved variable still gives it a key; otherwise the first remaining provider the CLI can select
  if (!removed.some((p) => p.id === current) || currentKeepsKey) return;
  const remaining = configured.filter((p) => !removed.includes(p));
  if (remaining.length > 0) {
    // the first remaining provider the CLI can select (what setProvider accepts). Its key is loaded BEFORE the choice is written and no load is left running, as /login
    // does (O5 of 3.5c1): setProvider's background load, still reading when a /login right after stored a new key, put the OLD key back into the cache (review A-1)
    const next = remaining.find((p) => providerInfo(p.id) !== null && defaultStoredProtocol(p.id) !== undefined);
    if (next === undefined) { tell(ctx, LOGOUT_TEXT.stays(nameOf(current))); return; }
    if (await readProviderKey(next.id, keyOriginOf(next.id), ctx) === null) return;
    if (!await revalidate()) return;
    const switched = switchTo(next.id, opened);
    if (switched) {
      ctx.providerSelected?.(next.id, switched.protocol);
      say(ctx, `Switched to ${next.name}`);
    } else tell(ctx, LOGOUT_TEXT.stays(nameOf(current)));
  } else if (result !== 'all') {
    ctx.app.notify('No providers configured. Use /login to sign in.');
  }
}
