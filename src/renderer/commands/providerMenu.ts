/**
 * `/provider` (Codeep 4.0, phase 3, step 3.5c1 O1, O2, O5, O6).
 *
 *   /provider, /provider list      the picker of the providers the registry holds, in its order (the order of the file). An item says, besides the provider's
 *                                  description: why the CLI cannot use it (`ProviderInfo.unusable`; picking it is refused with that sentence), the protocols it
 *                                  offers when there are several (the names of the file, the one in use marked), and that its only stored key is for another
 *                                  address (VA-N3 of 3.6a). Before the picker: one line for the providers the file has but the loader disabled, and the loader's
 *                                  warnings (SCHEMA 18), at most ten. No provider at all: the sentence of the source instead of an empty picker.
 *   /provider use <id> [protocol]  the provider, and the protocol by its name in the file (`openai-chat`, `anthropic`). The same provider keeps its model (as the old
 *                                  /protocol did: the models belong to the provider), another one gets its default model and, without a protocol, the one it
 *                                  starts on (SCHEMA 5 step 3, config/providerRegistry.ts `defaultStoredProtocol`).
 *   /provider add|remove|import|set-url|edit   a sentence that names the terminal command (the wizard inside Codeep is step 3.5d).
 *
 * A change waits for the key of the new (provider, origin) to be loaded before it is announced (O5: `getApiKey` reads only the cache), and is refused while a run is
 * going (O6: the same rule as a swap of the providers). `setProvider`, `getCurrentProvider` and `getModelsForCurrentProvider` keep their behaviour (the corpora call
 * them directly); the rules of this command are here. No provider id is written in this file.
 */
import { config, getApiKey, getCurrentProvider, keyMissingMessage, keyOriginOf, loadApiKey, resolveBaseUrl, storedKeyOrigins } from '../../config/index';
import { originOf } from '../../config/keyOrigin';
import { disabledInFile, emptyRegistrySentence, installedProviderFileState, unavailableProviderSentence } from '../../config/providerFile';
import { defaultStoredProtocol, firstUsableProviderId, listProviders, offeredProtocolIds, protocolIdOf, providerInfo, storedNameOf, storedProtocolId } from '../../config/providerRegistry';
import type { ProviderInfo, StoredProtocol } from '../../config/providerRegistry';
import { authModeFor, keyRequired } from '../../config/providerRequest';
import { activeRunCount } from '../../config/runTracker';
import { isProtocolId, safeText } from '../../providers/index';
import type { AppCommandContext } from '../commands';
import { say } from './say';

const SEPARATOR = ' · ';
/** At most this many loader warnings are shown; the rest are counted. */
export const MAX_WARNINGS_SHOWN = 10;
/** At most this many disabled providers are named in the one line. */
const MAX_DISABLED_NAMED = 5;

export const PROVIDER_USAGE = 'Usage: /provider [list] | /provider use <id> [openai-chat|anthropic]';
/**
 * O6: the sentence of a change asked for while a run is going. 72 cells (step 3.5c4b B2): it fits the status bar whole at 80 columns, behind the --yolo badge
 * too (layout.ts STATUS_ROOM), and /provider, /login and /logout show it in the amber `warning` role.
 */
export const RUN_GOING = 'The provider cannot change during a run: try again when it has finished.';

/** Whether a run is going: the agent the TUI started, or any tracked request (config/runTracker.ts, the rule of a swap of the providers). */
export const runIsGoing = (ctx: AppCommandContext): boolean => ctx.isAgentRunning() || activeRunCount() > 0;

/** The provider the picker marks as current, read WITHOUT writing (during a run): the stored one, or the one getCurrentProvider would fall back to. /logout reads it too. */
export function currentWithoutWriting(): string {
  const stored = config.get('provider');
  if (providerInfo(stored) !== null || disabledInFile(stored) !== null) return stored;
  return firstUsableProviderId() ?? stored;
}

/** The stored protocol the provider would send over now: the stored one for the active provider when it offers it, else the one it starts on. */
function protocolInUse(id: string): StoredProtocol | undefined {
  const stored = storedProtocolId(config.get('protocol'));
  if (config.get('provider') === id && stored !== null && offeredProtocolIds(id).includes(stored)) return storedNameOf(stored) ?? undefined;
  return defaultStoredProtocol(id);
}

/** VA-N3 (3.6a): the provider has stored keys, none for the origin it sends to, and no key is readable there. Names the origin, never a value. */
function keyElsewhere(info: ProviderInfo): string | null {
  const origins = storedKeyOrigins(info.id);
  if (origins.length === 0) return null;
  const origin = keyOriginOf(info.id);
  if (origin === null || origins.includes(origin) || getApiKey(info.id, origin) !== '') return null;
  const auth = authModeFor(info.id, protocolInUse(info.id));
  if (auth === 'none') return null;
  const where = safeText(origin, 200);
  return keyRequired(auth)
    ? `no key for ${where} (the stored key is for another address)`
    : `requests to ${where} go without a key (the stored key is for another address)`;
}

/** The description of a picker item (O1). */
function describe(info: ProviderInfo, activeId: string): string {
  const parts: string[] = [];
  if (info.description !== '') parts.push(info.description);
  if (info.unusable !== null) parts.push(info.unusable);
  const offered = offeredProtocolIds(info.id);
  if (offered.length > 1) {
    const stored = info.id === activeId ? storedProtocolId(config.get('protocol')) : null;
    parts.push(`protocols: ${offered.map((p) => (p === stored ? `${p} (in use)` : p)).join(', ')}`);
  }
  const elsewhere = info.unusable === null ? keyElsewhere(info) : null;
  if (elsewhere !== null) parts.push(elsewhere);
  return parts.join(SEPARATOR);
}

/** The one line about the providers the file has and the loader disabled (they are not items: they have no configuration, often no name). */
function disabledLine(): string | null {
  const state = installedProviderFileState();
  if (state === null || state.disabled.length === 0) return null;
  const count = state.disabled.length;
  const named = state.disabled.slice(0, MAX_DISABLED_NAMED).map((p) => (p.id === null ? `#${p.index}` : safeText(p.id, 60)));
  const more = count > MAX_DISABLED_NAMED ? `, and ${count - MAX_DISABLED_NAMED} more` : '';
  return `${count === 1 ? '1 provider' : `${count} providers`} in ${safeText(state.path, 300)} cannot be used and ${count === 1 ? 'is' : 'are'} not listed: ${named.join(', ')}${more}. Run codeep provider list in a terminal for the reasons.`;
}

const PROVIDER_POINTER = /^\/providers\/(\d+)(?:\/|$)/;

/** The loader's warnings (SCHEMA 18: "shown at load and in /provider"), each with the provider it is about, at most MAX_WARNINGS_SHOWN; null when there are none. */
function warningsMessage(): string | null {
  const state = installedProviderFileState();
  if (state === null) return null;
  const warnings = state.diagnostics.filter((d) => d.level === 'warning');
  if (warnings.length === 0) return null;
  const lines = warnings.slice(0, MAX_WARNINGS_SHOWN).map((d) => {
    const at = PROVIDER_POINTER.exec(d.path);
    const id = at === null ? null : state.providerIds?.[Number(at[1])] ?? null;
    const label = at === null ? 'the file' : `#${at[1]} ${id === null ? '(no valid id)' : safeText(id, 60)}`;
    return `  ${label}: ${safeText(d.message, 200)}${d.path === '' ? '' : ` (${safeText(d.path, 120)})`}`;
  });
  if (warnings.length > MAX_WARNINGS_SHOWN) lines.push(`  +${warnings.length - MAX_WARNINGS_SHOWN} more`);
  return [`${warnings.length === 1 ? '1 warning' : `${warnings.length} warnings`} in ${safeText(state.path, 300)} (the parts named are ignored):`, ...lines].join('\n');
}

/** `/provider` and `/provider list`. */
export function showProviderMenu(ctx: AppCommandContext): void {
  const providers = listProviders();
  if (providers.length === 0) {
    say(ctx, emptyRegistrySentence());
    return;
  }
  // outside a run the fallback of getCurrentProvider may write (as in 3.14.0); during a run nothing is written (O1, review F20)
  const current = runIsGoing(ctx) ? currentWithoutWriting() : getCurrentProvider().id;
  const items = providers.map((p) => ({ key: p.id, label: p.name, description: describe(p, current) }));
  const warnings = warningsMessage();
  if (warnings !== null) ctx.app.addMessage({ role: 'system', content: warnings });
  const disabled = disabledLine();
  if (disabled !== null) say(ctx, disabled);
  ctx.app.showSelect('Select Provider', items, current, (item) => {
    void chooseProvider(item.key, undefined, ctx);
  });
}

/** The sentence for a provider that needs a key it does not have at this origin (O2): the request path's own sentence when it says more, else a plain one. */
function missingKeySentence(id: string, name: string, origin: string): string {
  const said = keyMissingMessage(id, origin);
  return said === 'API key not configured' ? `No key for ${name} at ${safeText(origin, 200)}: run /login to store one.` : said;
}

/**
 * Selects `id`, and `protocol` (a name of the file) when given. Every refusal is a sentence and writes nothing. Resolves once the key of the new origin is loaded and
 * the change is announced (O5).
 */
/**
 * Provider changes run one after another (step 3.5c1 review C-1): a change reads the active provider and protocol, waits for the key of the new origin, then writes. The App
 * does not await commands and the picker starts a change without waiting, so a second change started while the first one's key loads would otherwise read the stale choice
 * and leave a provider/protocol pair nobody asked for. Each change starts when the previous one has ended (or failed).
 */
let changes: Promise<void> = Promise.resolve();

/**
 * Runs `change` once every provider change queued before it has ended (or failed), and queues the next one behind it. The ONE queue of /provider, /login and /logout
 * (step 3.5c3b L0): a /login or /logout that switches the provider never interleaves with a /provider change, in either order.
 */
export function queueProviderChange<T>(change: () => Promise<T>): Promise<T> {
  const next = changes.then(change);
  changes = next.then(() => {}, () => {});
  return next;
}

export function chooseProvider(id: string, protocol: string | undefined, ctx: AppCommandContext): Promise<void> {
  return queueProviderChange(() => chooseProviderNow(id, protocol, ctx));
}

async function chooseProviderNow(id: string, protocol: string | undefined, ctx: AppCommandContext): Promise<void> {
  if (runIsGoing(ctx)) {
    ctx.app.notifyWarn(RUN_GOING, undefined, 'warning');
    return;
  }
  const info = providerInfo(id);
  if (info === null) {
    if (listProviders().length === 0) say(ctx, emptyRegistrySentence());
    else if (disabledInFile(id) !== null) say(ctx, unavailableProviderSentence(id) ?? `Provider ${safeText(id, 60)} is disabled in the providers file.`);
    else say(ctx, `Unknown provider: ${safeText(id, 60)}. Run /provider to see the ones you can use.`);
    return;
  }
  const name = info.name;
  if (info.unusable !== null) {
    say(ctx, `${name} cannot be selected: ${info.unusable}.`);
    return;
  }
  const offered = offeredProtocolIds(id);
  if (protocol !== undefined && !(isProtocolId(protocol) && offered.includes(protocol))) {
    ctx.app.notify(`${name} offers ${offered.join(', ')}: "${safeText(protocol, 40)}" is not one of them.`);
    return;
  }
  const active = config.get('provider') === id;
  const stored = storedProtocolId(config.get('protocol'));
  const storedOffered = stored !== null && offered.includes(stored);
  let wanted: StoredProtocol | undefined;
  if (protocol !== undefined) wanted = storedNameOf(protocol as Parameters<typeof storedNameOf>[0]) ?? undefined;
  else if (active && storedOffered) wanted = storedNameOf(stored) ?? undefined;
  else wanted = defaultStoredProtocol(id);
  if (wanted === undefined) {
    ctx.app.notify(`${name} cannot be selected: ${info.unusable ?? 'it offers no protocol this version of Codeep can store'}.`);
    return;
  }
  if (active && storedOffered && config.get('protocol') === wanted) {
    ctx.app.notify(`Already using ${name} (${protocolIdOf(wanted)}).`);
    return;
  }
  // O5: the key of the new (provider, origin) is loaded BEFORE the choice is written: a request that reads the choice afterwards finds the key in the cache
  // (getApiKey reads only the cache). The origin is the one keyOriginOf gives once the choice is written.
  const origin = originOf(resolveBaseUrl(id, wanted));
  // a key that cannot be read is no key (the sentence below says so); never an unhandled rejection: the picker does not await this function
  await loadApiKey(id, origin).catch(() => '');
  if (runIsGoing(ctx)) {
    ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); // a run started while the key was read
    return;
  }
  if (!active) {
    config.set('provider', id);
    config.set('model', info.defaultModel); // another provider gets its own default model; the same provider keeps its model (O2, Q1)
  }
  if (config.get('protocol') !== wanted) config.set('protocol', wanted);
  ctx.app.notify(`Provider: ${name} (${protocolIdOf(wanted)})`);
  if (!active && info.defaultModel === '') ctx.app.notify(`${name} names no default model: choose one with /model.`);
  if (origin !== null && keyRequired(authModeFor(id, wanted)) && getApiKey(id, origin) === '') say(ctx, missingKeySentence(id, name, origin));
}

/** `/provider <args>`: the list, `use`, or the sentence for a sub-command that lives in the terminal. */
export async function providerCommand(args: string[], ctx: AppCommandContext): Promise<void> {
  const sub = args[0];
  if (sub === undefined || sub === 'list') {
    if (args.length > 1) { ctx.app.notify(PROVIDER_USAGE); return; }
    showProviderMenu(ctx);
    return;
  }
  if (sub === 'use') {
    if (args.length < 2 || args.length > 3) { ctx.app.notify(PROVIDER_USAGE); return; }
    await chooseProvider(args[1], args[2], ctx);
    return;
  }
  if (sub === 'add' || sub === 'remove' || sub === 'import' || sub === 'set-url') {
    ctx.app.notify(`/provider ${sub} is a terminal command for now: run codeep provider ${sub} in a terminal (codeep provider help lists what it takes).`);
    return;
  }
  if (sub === 'edit') {
    const where = installedProviderFileState()?.path;
    ctx.app.notify(`There is no /provider edit: edit ${where === undefined ? 'providers.json' : safeText(where, 300)} by hand, or change an address with codeep provider set-url <id> <address> in a terminal.`);
    return;
  }
  ctx.app.notify(PROVIDER_USAGE);
}
