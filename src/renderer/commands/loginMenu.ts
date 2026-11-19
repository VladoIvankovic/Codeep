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
  approvedEnvVariable, clearApiKey, config, getApiKey, getCurrentProvider, getSyncToken, isKeySyncEnabled, keyOriginOf, loadApiKey, loadStoredApiKey,
  revocableEnvApproval, setApiKey, storedKeyOrigins,
} from '../../config/index';
import { KeyNotStoredError } from '../../config/configStore';
import { ENV_NAME, PASTABLE_ID, shownName } from '../../config/keyApproval';
import { isPlainOrigin } from '../../config/keyOrigin';
import { EMPTY_KEY_SENTENCE } from '../../config/keyStore';
import { resetModelListCache } from '../../config/modelList';
import { emptyRegistrySentence } from '../../config/providerFile';
import { defaultStoredProtocol, listProviders, providerInfo } from '../../config/providerRegistry';
import { authModeFor, keyRequired } from '../../config/providerRequest';
import { safeText } from '../../providers/index';
import type { AppCommandContext } from '../commands';
import type { LoginProvider } from '../handlers';
import { currentWithoutWriting, queueProviderChange, RUN_GOING, runIsGoing } from './providerMenu';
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
  runGoing: (name: string): string => `${name} is in use by the run that is going: try /logout again when it has finished.`,
  nothingStored: (name: string, variable: string): string => `Nothing is stored for ${name}; ${shownName(variable)} gives it its key.`,
  variableStays: (name: string, variable: string, revoke: string | null): string =>
    `${shownName(variable)} still gives ${name} a key: Codeep reads it from the environment it was started with. Unset it and start Codeep again to log out fully.${revoke === null ? '' : ` Or run: ${revoke}`}`,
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
export function loginCommand(ctx: AppCommandContext): void {
  if (listProviders().length === 0) {
    say(ctx, emptyRegistrySentence());
    return;
  }
  const items = loginItems();
  ctx.app.showLogin(items, async (result) => {
    if (!result) return;
    await queueProviderChange(() => loginWith(result, items, ctx));
  }, keysPushed);
}

/**
 * Writes the choice of another provider as setProvider writes it (the provider, its default model, the protocol it starts on), WITHOUT setProvider's background key
 * load: the caller (/login, the switch of /logout) loaded the key of the new origin first (O5 of 3.5c1), and a background load still running when /login stores a new
 * key could put the OLD key back into the cache after it. False when the provider offers no protocol the CLI can store.
 */
function switchTo(id: string): boolean {
  const info = providerInfo(id);
  const protocol = defaultStoredProtocol(id);
  if (info === null || protocol === undefined) return false;
  config.set('provider', id);
  config.set('model', info.defaultModel);
  config.set('protocol', protocol);
  return true;
}

/** Enter on a /login item, in the provider queue: L3 (the address again), L0 (a run), the switch, then the key (or none). Never throws. */
async function loginWith(result: { providerId: string; apiKey: string }, items: readonly LoginItem[], ctx: AppCommandContext): Promise<void> {
  const id = result.providerId;
  const name = nameOf(id);
  // L3: the address is read again before anything changes; for a provider not in use it is the address of its starting entry, the one the switch keeps
  const now = keyOriginOf(id);
  const refusal = refusalOf(id, now);
  if (refusal !== null || now === null) { tell(ctx, refusal ?? LOGIN_TEXT.noAddress(name, id)); return; }
  const item = items.find((i) => i.id === id);
  if (item === undefined || now !== item.keyOrigin) { tell(ctx, LOGIN_TEXT.changed(name)); return; }
  const none = item.noApiKey === true && item.keyOptional !== true;
  if (result.apiKey === '' && !none && item.keyOptional !== true) { ctx.app.notify(EMPTY_KEY_SENTENCE); return; }
  // L0: a switch waits for no run (a Telegram message can start one while the panel is open); a key for the provider in use may be stored during a run (3.5b)
  const switching = config.get('provider') !== id;
  if (switching) {
    if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; }
    // O5 of 3.5c1: the key of the new origin is in the cache before the choice is written (getApiKey reads only the cache); a key that cannot be read is none
    await loadApiKey(id, now).catch(() => '');
    if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; } // a run started while the key was read
    // L3 again, after the read and BEFORE anything is written (review A-3): the address may have moved while the key was read; for a provider not in use this is the
    // address of its starting entry, the one the switch keeps
    if (keyOriginOf(id) !== now) { tell(ctx, LOGIN_TEXT.changed(name)); return; }
    if (!switchTo(id)) { say(ctx, LOGIN_TEXT.couldNotSwitch(name)); return; }
  }
  if (none) {
    say(ctx, LOGIN_TEXT.noKeyNeeded(name, switching)); // nothing is stored (L4)
    return;
  }
  if (result.apiKey === '') {
    // bearer-optional, an empty Enter: nothing is stored, a stored key is never overwritten (L4, Q7); an approved variable that answers first is named (L5, review C-1)
    const kept = (await loadStoredApiKey(id, now).catch(() => '')) !== '';
    const variable = approvedEnvVariable(id, now);
    if (kept) {
      tell(ctx, LOGIN_TEXT.keyStays(name, now, switching));
      if (variable !== null) tell(ctx, LOGIN_TEXT.envFirst(variable));
    } else {
      tell(ctx, variable !== null ? LOGIN_TEXT.envGives(name, variable, switching) : LOGIN_TEXT.noKey(name, now, switching));
    }
    return;
  }
  // the key is bound to the address the provider sends to now: the one shown (a switch to its starting entry keeps it); a change by another process between the switch
  // and here is refused too (review A-2)
  const bound = keyOriginOf(id);
  if (bound !== now) { tell(ctx, LOGIN_TEXT.changed(name)); return; }
  try {
    await setApiKey(result.apiKey, id, bound);
    resetModelListCache(); // a list fetched without this key (or with another one) is not served from the cache (O7)
    ctx.app.notify('Logged in successfully');
    const variable = approvedEnvVariable(id, bound);
    if (variable !== null) tell(ctx, LOGIN_TEXT.envFirst(variable));
  } catch (error) {
    say(ctx, error instanceof KeyNotStoredError ? error.message : 'Could not save the API key (secure storage unavailable).');
  }
}

type LogoutItem = { id: string; name: string; isCurrent: boolean };

/** `/logout`. */
export function logoutCommand(ctx: AppCommandContext): void {
  const providers = listProviders();
  if (providers.length === 0) {
    say(ctx, emptyRegistrySentence());
    return;
  }
  // outside a run the fallback of getCurrentProvider may write, as in 3.14.0 (the identity corpus records it); during a run nothing is written (as /provider)
  const currentId = runIsGoing(ctx) ? currentWithoutWriting() : getCurrentProvider().id;
  const configured: LogoutItem[] = providers
    .filter((p) => !!getApiKey(p.id, keyOriginOf(p.id)) || storedKeyOrigins(p.id).length > 0)
    .map((p) => ({ id: p.id, name: p.name, isCurrent: p.id === currentId }));
  if (configured.length === 0) { ctx.app.notify('No providers configured'); return; }
  ctx.app.showLogoutPicker(configured, async (result) => {
    if (result === null) return;
    await queueProviderChange(() => logoutWith(result, configured, ctx));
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
async function logoutWith(result: string, configured: readonly LogoutItem[], ctx: AppCommandContext): Promise<void> {
  const targets = result === 'all' ? configured : configured.filter((p) => p.id === result);
  const current = currentWithoutWriting();
  // L0: the provider in use is not logged out from under a run; the keys of the others may go
  if (runIsGoing(ctx) && targets.some((p) => p.id === current)) {
    tell(ctx, LOGOUT_TEXT.runGoing(nameOf(current)));
    return;
  }
  const removed: LogoutItem[] = [];
  const kept: string[] = [];
  const envOnly: string[] = [];
  const envSentences: string[] = [];
  let currentKeepsKey = false;
  // Awaited one by one: reporting "Logged out" before the keychain
  // answered is how a refused delete used to pass for a logout.
  for (const p of targets) {
    const origin = keyOriginOf(p.id);
    const variable = approvedEnvVariable(p.id, origin);
    // what was stored is read before it goes, and only when a variable answers (the sentence differs); a store that cannot be read stored nothing we can name
    const stored = variable !== null && (storedKeyOrigins(p.id).length > 0 || (await loadStoredApiKey(p.id, origin).catch(() => '')) !== '');
    if (!(await clearApiKey(p.id))) { kept.push(p.name); continue; }
    removed.push(p);
    if (variable === null) continue;
    if (p.id === current) currentKeepsKey = true;
    if (stored) {
      envSentences.push(LOGOUT_TEXT.variableStays(p.name, variable, revokeCommand(p.id, origin, variable)));
    } else {
      envOnly.push(p.id);
      envSentences.push(LOGOUT_TEXT.nothingStored(p.name, variable));
    }
  }
  resetModelListCache(); // a list fetched with a key that is gone now is not served from the cache (O7)
  if (kept.length > 0) {
    say(ctx, `Could not remove the stored key for ${kept.join(', ')} — still logged in. Delete the "codeep" item from your system keychain, then run /logout again.`);
  }
  if (removed.length === 0) return;
  const loggedOut = removed.filter((p) => !envOnly.includes(p.id));
  if (loggedOut.length > 0) {
    if (result === 'all' && kept.length === 0 && envOnly.length === 0) {
      ctx.app.notify('Logged out from all providers. Use /login to sign in.');
    } else {
      say(ctx, `Logged out from ${loggedOut.map((p) => p.name).join(', ')}`);
    }
  }
  for (const sentence of envSentences) tell(ctx, sentence);
  // Q8: the provider in use stays while an approved variable still gives it a key; otherwise the first remaining provider the CLI can select
  if (!removed.some((p) => p.id === current) || currentKeepsKey) return;
  const remaining = configured.filter((p) => !removed.includes(p));
  if (remaining.length > 0) {
    if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; } // a run started while the keys were removed
    // the first remaining provider the CLI can select (what setProvider accepts). Its key is loaded BEFORE the choice is written and no load is left running, as /login
    // does (O5 of 3.5c1): setProvider's background load, still reading when a /login right after stored a new key, put the OLD key back into the cache (review A-1)
    const next = remaining.find((p) => providerInfo(p.id) !== null && defaultStoredProtocol(p.id) !== undefined);
    if (next === undefined) { tell(ctx, LOGOUT_TEXT.stays(nameOf(current))); return; }
    await loadApiKey(next.id, keyOriginOf(next.id)).catch(() => '');
    if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; } // a run started while the key was read
    if (switchTo(next.id)) say(ctx, `Switched to ${next.name}`);
    else tell(ctx, LOGOUT_TEXT.stays(nameOf(current)));
  } else if (result !== 'all') {
    ctx.app.notify('No providers configured. Use /login to sign in.');
  }
}
