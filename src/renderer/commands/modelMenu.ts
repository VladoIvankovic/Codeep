/**
 * `/model` and `/model pull|browse|rm` (Codeep 4.0, phase 3, step 3.5c1 O7, O8).
 *
 * `/model` offers the models of the ACTIVE provider from its entry in the providers file (SCHEMA 8.3), one way for every provider:
 *   - the active provider is not in the source: a sentence (the file's own reason when there is a file), never an empty picker;
 *   - `models.endpoint` is null: the visible entries of `models.list`;
 *   - the stored protocol is not one the provider offers: the visible entries, and a sentence (no entry to send the request over);
 *   - else the list is fetched (config/modelList.ts: the address, the signing entry and the shape by `kind`), with the key of (provider, origin of the URL) loaded
 *     and awaited first (O5) and the approval recipe of SCHEMA 16.3; a failure or an empty answer shows the visible entries, or, when there are none, a sentence
 *     with the URL, the reason and the two ways out (another address, or the model typed into the configuration).
 * One set of texts for every kind, with the provider's NAME. No provider id and no template address is written here.
 *
 * `/model pull|browse|rm|remove|delete` start the `ollama` program on this machine: only for a provider of `kind: ollama`, at the native root of the SAME entry the
 * model list uses, and with OLLAMA_HOST set to that address, so the program talks to the daemon that was checked (3.5a E-2).
 */
import { execFile } from 'child_process';
import { config } from '../../config/index';
import { EMPTY_LIST_REASON, modelListGeneration } from '../../config/modelList';
import type { CleanedList } from '../../config/modelList';
import { isLocalOllamaAddress } from '../../config/ollamaAddress';
import { emptyRegistrySentence, unavailableProviderSentence } from '../../config/providerFile';
import { listProviders, providerFor, providerInfo, storedProtocolId } from '../../config/providerRegistry';
import type { ProviderInfo } from '../../config/providerRegistry';
import { entryFor } from '../../config/providerRequest';
import { ollamaNativeRoot, safeText } from '../../providers/index';
import type { ProviderConfig } from '../../providers/index';
import { OLLAMA_CODING_MODELS, catalogAgentHint } from '../../utils/ollamaCatalog';
import { ollamaModelHint } from '../ollamaHint';
import { KEY_READ_TIMEOUT, providerSelection, queueProviderChange, refreshForChange, stillSelected } from './providerCommandState';
import type { ProviderSelection } from './providerCommandState';
import { requestModelList } from './modelListRequest';
import type { AppCommandContext } from '../commands';

/** The sub-commands of `/model` that drive the `ollama` program; checked BEFORE a profile name (step 3.5c1 O8, Q6). */
export const OLLAMA_SUBCOMMANDS: readonly string[] = ['pull', 'browse', 'rm', 'remove', 'delete'];

interface MenuItem {
  key: string;
  label: string;
  description: string;
}

const SEPARATOR = ' · ';

/** The name a sentence uses for the provider: its name in the source, else its id (terminal-safe). */
const nameOf = (providerId: string, info: ProviderInfo | null): string => info?.name ?? safeText(String(providerId), 60);

/** Why there is no picker for a stored provider the source does not have: the file's own sentence, or the empty registry, or a plain one. */
export function providerNotAvailableSentence(providerId: string): string {
  const fromFile = unavailableProviderSentence(providerId);
  if (fromFile !== null) return fromFile;
  if (listProviders().length === 0) return emptyRegistrySentence();
  return `Provider "${safeText(String(providerId), 60)}" is not available: choose one with /provider.`;
}

/** The sentence for a stored protocol the provider does not offer (there is no entry to ask, or to start ollama at). */
function unofferedProtocolSentence(providerId: string, name: string): string {
  const stored = storedProtocolId(config.get('protocol'));
  return `${name} does not offer the stored protocol${stored === null ? '' : ` (${stored})`}. Choose one with /provider use ${safeText(String(providerId), 60)} <protocol>.`;
}

/** The static picker items: label = id, description = the name (when it is not the id) and the description of the entry (step 3.5c1 O7(e)). */
function listedItems(info: ProviderInfo): MenuItem[] {
  return info.models.map((m) => ({ key: m.id, label: m.id, description: [m.name !== m.id ? m.name : '', m.description].filter((part) => part !== '').join(SEPARATOR) }));
}

/** One line for the fetched ids that were left out, or null when none were. */
function leftOutLine(url: string, list: CleanedList): string | null {
  const parts: string[] = [];
  if (list.unusable > 0) parts.push(`${list.unusable} not usable as an id`);
  if (list.hidden > 0) parts.push(`${list.hidden} hidden or replaced in the provider's list`);
  if (list.duplicates > 0) parts.push(`${list.duplicates} duplicate${list.duplicates === 1 ? '' : 's'}`);
  if (list.beyondCap > 0) parts.push(`${list.beyondCap} beyond the first ${list.models.length}`);
  if (parts.length === 0) return null;
  const total = list.unusable + list.hidden + list.duplicates + list.beyondCap;
  return `${total} model id${total === 1 ? '' : 's'} from ${safeText(url, 300)} left out: ${parts.join(', ')}.`;
}

/** SCHEMA 6 ollama (5): a failure names the provider's address and OLLAMA_HOST. */
function ollamaClause(provider: ProviderConfig, baseUrl: string): string {
  if (provider.kind !== 'ollama') return '';
  return ` Is Ollama running at ${safeText(baseUrl, 300)}? Codeep asks the provider's address (codeep provider set-url changes it), not OLLAMA_HOST.`;
}

const CHANGED = 'The providers or selection changed. Run /model again.';

function modelSelectionMatches(ctx: AppCommandContext, opened: ProviderSelection, generation?: number): boolean {
  if (stillSelected(opened) && (generation === undefined || generation === modelListGeneration())) return true;
  ctx.app.notify(CHANGED);
  return false;
}

/** `/model` with no sub-command and no profile: the picker of the active provider's models. */
export async function showModelMenu(ctx: AppCommandContext): Promise<void> {
  const opened = await queueProviderChange(async () => await refreshForChange(ctx) ? providerSelection() : null);
  if (!opened || !modelSelectionMatches(ctx, opened)) return;
  const generation = modelListGeneration();
  const matches = () => modelSelectionMatches(ctx, opened, generation);
  const providerId = opened.provider;
  const provider = providerFor(providerId);
  const info = providerInfo(providerId);
  if (provider === null || info === null) {
    ctx.app.notify(providerNotAvailableSentence(providerId));
    return;
  }
  const name = info.name;
  const pick = (item: { key: string }): Promise<void> => queueProviderChange(async () => {
    if (!await refreshForChange(ctx) || !matches()) return;
    config.set('model', item.key);
    ctx.app.notify(`Model: ${item.key}`);
  });
  const show = (items: MenuItem[]): void => ctx.app.showSelect(`Select ${name} model (${items.length})`, items, opened.model, pick, 'model');
  const listed = listedItems(info);
  // The request is the one the Ollama health check makes too (./modelListRequest.ts, step 3.5c2 O6): the selected entry, models.endpoint, the key loaded and
  // awaited first (O5), the recipe of SCHEMA 16.3, fetchModelList.
  const asked = await requestModelList(providerId, {
    onAsk: () => ctx.app.notify(`Fetching models from ${name}…`),
    beforeSend: () => queueProviderChange(() => refreshForChange(ctx)),
  });
  if (!await queueProviderChange(() => refreshForChange(ctx)) || !matches()) return;
  if (!asked.asked) {
    if (asked.why === 'changed') return;
    if (asked.why === 'key-timeout' || asked.why === 'update-pending') {
      ctx.app.notifyWarn(asked.why === 'key-timeout' ? KEY_READ_TIMEOUT : 'Provider update in progress. Try /model again later.', undefined, 'warning');
      return;
    }
    // no endpoint: the visible entries; a stored protocol the provider does not offer: a sentence too (there is no entry to send the request over)
    if (asked.why === 'no-entry') ctx.app.notify(unofferedProtocolSentence(providerId, name));
    show(listed);
    return;
  }
  const { selected, target, result } = asked;
  const url = safeText(target.url, 300);
  if (result.ok) {
    const line = leftOutLine(target.url, result.list);
    if (line !== null) ctx.app.notify(line);
    show(result.list.models.map((m) => ({
      key: m.id,
      label: m.id,
      description: [m.name, provider.kind === 'ollama' ? ollamaModelHint(m.id) : m.description].filter((part) => part !== '').join(SEPARATOR),
    })));
    return;
  }
  if (provider.kind === 'ollama' && result.reason === EMPTY_LIST_REASON) {
    // Ollama answered and has nothing pulled: running, not unreachable (step 3.5c1 review A-2)
    const advice = `${name} has no models yet (${url} answered an empty list): pull one with /model pull <model>, or pick one with /model browse.`;
    if (listed.length > 0) {
      ctx.app.notify(`${advice} Showing the models ${name} lists.`);
      show(listed);
      return;
    }
    ctx.app.notify(advice);
    return;
  }
  const clause = ollamaClause(provider, selected.baseUrl);
  if (listed.length > 0) {
    ctx.app.notify(`Could not list models from ${url} (${result.reason}); showing the models ${name} lists.${clause}`);
    show(listed);
    return;
  }
  ctx.app.notify(`Could not list models from ${url} (${result.reason}), and ${name} lists none. Change the address with: codeep provider set-url ${safeText(String(providerId), 60)} <address>, or set the model directly (config key "model").${clause}`);
}

// ---------------------------------------------------------------- /model pull|browse|rm

/** OLLAMA_HOST for the `ollama` program: scheme://host:port of the checked address, the default port written out, IPv6 in brackets; null when the address has a path. */
export function ollamaHostOf(root: string): string | null {
  let url: URL;
  try {
    url = new URL(root);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return null;
  if (url.pathname !== '' && url.pathname !== '/') return null;
  const port = url.port !== '' ? url.port : url.protocol === 'https:' ? '443' : '80';
  return `${url.protocol}//${url.hostname}:${port}`;
}

type Daemon = { readonly providerId: string; readonly root: string; readonly local: boolean; readonly ollamaHost: string | null } | { readonly refusal: string };

/** Where the `ollama` program would act for the active provider: the native root of its selected entry, or why it cannot. */
function ollamaDaemon(sub: string): Daemon {
  const providerId = config.get('provider');
  const provider = providerFor(providerId);
  const info = providerInfo(providerId);
  const name = nameOf(providerId, info);
  if (provider === null || provider.kind !== 'ollama') {
    return { refusal: `/model ${sub} works with a provider of kind ollama; ${name} is not one. Switch with /provider.` };
  }
  const entry = entryFor(providerId, config.get('protocol'));
  if (entry === null) return { refusal: unofferedProtocolSentence(providerId, name) };
  const root = ollamaNativeRoot(entry.baseUrl);
  return { providerId: String(providerId), root, local: isLocalOllamaAddress(root), ollamaHost: ollamaHostOf(root) };
}

/** The environment of the `ollama` program: this process's, with OLLAMA_HOST pointing at the checked daemon. */
const ollamaEnv = (host: string): NodeJS.ProcessEnv => ({ ...process.env, OLLAMA_HOST: host });

/**
 * The refusal for a LOCAL address the program cannot be pointed at (it takes no path), with the way out: a 3.x ollamaUrl that already ended in /v1 was migrated to
 * .../v1/v1, whose native root keeps a path (step 3.5c1 review C-11, D-1). No promise about which daemon a hand-run ollama would reach.
 */
const pathRefusal = (sub: string, daemon: { readonly providerId: string; readonly root: string }): string =>
  `/model ${sub} cannot point the ollama program at ${safeText(daemon.root, 300)} on this machine: OLLAMA_HOST takes no path. If the address is wrong, change it with: codeep provider set-url ${safeText(daemon.providerId, 60)} <address>.`;

/** `/model pull|browse|rm|remove|delete`: true when `args` named one (and it was handled), false otherwise. */
export async function ollamaSubcommand(args: string[], ctx: AppCommandContext): Promise<boolean> {
  const sub = args[0];
  if (sub === undefined || !OLLAMA_SUBCOMMANDS.includes(sub)) return false;
  await queueProviderChange(async () => {
    if (await refreshForChange(ctx)) runOllamaSubcommand(sub, args[1], ctx);
  });
  return true;
}

function runOllamaSubcommand(sub: string, modelName: string | undefined, ctx: AppCommandContext): void {
  const opened = providerSelection();
  const daemon = ollamaDaemon(sub === 'remove' || sub === 'delete' ? 'rm' : sub);
  if ('refusal' in daemon) {
    ctx.app.notify(daemon.refusal);
    return;
  }
  const root = safeText(daemon.root, 300);
  const execute = (verb: 'pull' | 'rm', model: string): void => {
    if (!daemon.local) {
      const instruction = sub === 'pull' ? '\nSSH into that machine and run:' : ' SSH in and run:';
      ctx.app.notify(`Ollama is on a remote server (${root}).${instruction} ollama ${verb} ${model}`);
      return;
    }
    if (daemon.ollamaHost === null) { ctx.app.notify(pathRefusal(sub === 'browse' ? sub : verb, daemon)); return; }
    const pull = verb === 'pull';
    ctx.app.notify(pull ? `Pulling ${model}... (this may take a while)` : `Removing ${model}…`);
    const timeout = pull ? (sub === 'browse' ? 1_200_000 : 600_000) : 60_000;
    execFile('ollama', [verb, model], { timeout, env: ollamaEnv(daemon.ollamaHost) }, (err) => {
      // A pull takes minutes: its result is said whatever runs or is selected by then. Only the hint to select the model needs the same provider.
      if (err) ctx.app.notify(`${pull ? 'Pull' : 'Remove'} of ${model} failed: ${err.message}`);
      else if (!pull) ctx.app.notify(`✓ Removed ${model}`);
      else ctx.app.notify(`✓ ${model} ready${config.get('provider') === opened.provider ? ' — use /model to select it' : ''}`);
    });
  };

  if (sub === 'browse') {
    const items = OLLAMA_CODING_MODELS.map(m => ({
      key: m.pull,
      label: m.name,
      description: `${m.pull} · ${m.vram} · ${catalogAgentHint(m.params)} — ${m.description}`,
    }));
    ctx.app.showSelect('Recommended coding models (pull)', items, '', (item) => queueProviderChange(async () => {
      if (await refreshForChange(ctx) && modelSelectionMatches(ctx, opened)) execute('pull', item.key);
    }));
    return;
  }
  const verb = sub === 'pull' ? 'pull' : 'rm';
  if (!modelName) { ctx.app.notify(`Usage: /model ${verb} <model-name>`); return; }
  execute(verb, modelName);
}
