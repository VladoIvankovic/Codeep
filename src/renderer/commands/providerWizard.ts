import { moveApiKeySlot } from '../../config/index';
import { defaultProvidersPath } from '../../config/providerFile';
import { originOf } from '../../config/keyOrigin';
import { safeText } from '../../providers/index';
import { PROVIDER_USAGE, readProviderWriteTargets, runProviderCommand, type ProviderIO } from '../../utils/providerCommand';
import type { ConfirmOptions } from '../App';
import type { AppCommandContext } from '../commands';
import { wrapWords } from '../components/LoginPanel';
import { loginCommand } from './loginMenu';
import { KEY_WRITE_PENDING, KeyWriteUnavailable, hasPendingProviderKeyWrite, providerSelection, queueProviderChange, RUN_GOING, runIsGoing, stillSelected, writeProviderKey } from './providerCommandState';

const GUIDE = {
  add: 'Use /provider add to answer three questions, or /provider add <id> --name <name> --url <address> [--protocol openai-chat|anthropic] [--model <id>]. Give keys only to /login. Recipes: https://codeep.dev/docs/providers/',
  import: 'Use /provider import <local providers.json path>. No URL, stdin or API key.',
  remove: 'Use /provider remove to choose an entry, or /provider remove <id> [--position N]. Removing an entry does not erase its keys.',
  'set-url': 'Use /provider set-url <id> <address> [--protocol <name>]. Do not include credentials in the address.',
  edit: 'To edit an address: /provider edit <id> <address> [--protocol <name>]. For other fields, edit providers.json by hand and reopen /provider.',
};
type Sub = keyof typeof GUIDE;
type Choice = 'yes' | 'no' | 'cancel';
const sessions = new WeakMap<AppCommandContext['app'], AbortController>();
// Same minimum and fallback as App.renderChat and Screen. No key may authorize a page that doesn't fit.
const size = () => ({ width: process.stdout.columns ?? 80, height: process.stdout.rows ?? 24 });
const fits = ({ width, height } = size()) => width >= 40 && height >= 10;

/** A new wizard settles any question it superseded. Neither a replayed button nor a late key read can answer a newer question. */
function question(ctx: AppCommandContext, signal: AbortSignal, options: Pick<ConfirmOptions, 'title' | 'message' | 'confirmLabel' | 'cancelLabel'>, alternative?: string): Promise<Choice> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve('cancel'); return; }
    const finish = (choice: Choice) => { signal.removeEventListener('abort', cancel); resolve(choice); };
    const cancel = () => finish('cancel');
    signal.addEventListener('abort', cancel, { once: true });
    ctx.app.showConfirm({ ...options, onConfirm: () => finish('yes'), onCancel: cancel,
      ...(alternative ? { extraOption: { label: alternative, onSelect: () => finish('no') } } : {}),
    });
  });
}

/** App draws one row per string, with neither wrapping nor scrolling in showConfirm. Don't truncate warnings or put previews in persisted chat. */
async function review(ctx: AppCommandContext, signal: AbortSignal, lines: string[], deciding: boolean, alternative?: string): Promise<Choice> {
  const measured = size();
  if (!fits(measured)) return 'cancel';
  const width = measured.width - 2;
  const rows = Math.min(14, measured.height - 9);
  const text = lines.flatMap(line => line.split('\n').flatMap(part => wrapWords(safeText(part, Infinity), width)));
  const count = Math.max(1, Math.ceil(text.length / rows));
  for (let page = 0; page < count; page++) {
    if (signal.aborted || runIsGoing(ctx)) return 'cancel';
    const last = page === count - 1;
    const answer = await question(ctx, signal, {
      title: `${deciding ? 'Review provider change' : 'Provider management'}${count > 1 ? ` (${page + 1}/${count})` : ''}`,
      message: text.slice(page * rows, (page + 1) * rows),
      confirmLabel: !last ? 'Next' : deciding ? 'Yes' : 'Done',
      cancelLabel: deciding ? 'Cancel' : 'Close',
    }, last ? alternative : undefined);
    const now = size();
    if (now.width < measured.width || now.height < measured.height) return 'cancel';
    if (answer !== 'yes' || last) return answer;
  }
  return 'cancel';
}

async function refreshAfterWrite(ctx: AppCommandContext): Promise<string> {
  if (!runIsGoing(ctx) && ctx.refreshProviderFile) {
    try {
      const result = await ctx.refreshProviderFile();
      if (result?.status === 'applied' || result?.status === 'unchanged') {
        if (result.state.kind === 'unreadable') return 'File saved, but Codeep could not read the current providers.json. Reopen /provider when idle for details.';
        if (result.state.kind === 'file' && result.state.unwritten === undefined) return 'File saved. Codeep is using the current providers.json.';
      }
    } catch { /* Leave error details out of the receipt. */ }
  }
  return 'File saved. Reload not confirmed; reopen /provider when idle.';
}

async function write(ctx: AppCommandContext, signal: AbortSignal, sub: Sub, rest: string[], expectedRevision?: string | null): Promise<boolean> {
  const selection = providerSelection();
  const changed = () => !stillSelected(selection);
  const lines: string[] = [];
  const output = (line: string) => { lines.push(line.replace(PROVIDER_USAGE, GUIDE[sub])); };
  let cancelled = false;
  let written = false;
  const interrupted = () => cancelled || signal.aborted || !fits() || runIsGoing(ctx) || changed();
  const io: ProviderIO = {
    env: process.env, isTTY: false, log: output, error: output, interrupted,
    panel: {
      expectedRevision,
      onFileWritten: () => { written = true; },
      moveKey: (id, from, to) => writeProviderKey(id, () => moveApiKeySlot(id, from, to)),
      commit: (change, touchedIds) => queueProviderChange(async () => {
        // A late key move may still write to its destination or delete its source. Don't repurpose that id under it.
        if (touchedIds.some(hasPendingProviderKeyWrite)) { output(`Nothing was written. ${KEY_WRITE_PENDING}`); return 1; }
        try { return await change(); }
        finally {
          // A failed key move is still a committed file. Finish the refresh before a queued login can read the new origin.
          if (written) lines.unshift(await refreshAfterWrite(ctx));
        }
      }),
    },
    ask: async (prompt, alternative) => {
      if (interrupted()) return null;
      const answer = await review(ctx, signal, [...lines.splice(0), prompt.replace(/ \[y\/N\] $/, '')], true,
        alternative === 'keep-key' ? 'Keep key' : alternative === 'skip' ? 'Skip' : undefined);
      cancelled = answer === 'cancel';
      return interrupted() ? null : answer === 'yes' ? 'y' : 'n';
    },
  };
  try {
    await runProviderCommand([sub === 'edit' ? 'set-url' : sub, ...rest], io);
  } catch (error) {
    // Distinguish an unconfirmed native move from a failed file write. Never forward raw keychain errors.
    if (error instanceof KeyWriteUnavailable) {
      output(`${error.timedOut ? 'File saved. The key move timed out and may still complete.' : 'File saved. No new key move started.'} ${KEY_WRITE_PENDING}`);
    } else output(written ? 'File saved, but a follow-up step failed.' : 'The provider command failed. Check the file before retrying.');
  }

  if (signal.aborted) return written;
  if (runIsGoing(ctx)) { ctx.app.notifyWarn(written ? 'File saved. Open /provider when idle to reload.' : RUN_GOING, undefined, 'warning'); return written; }
  if (!written && changed()) { ctx.app.notify('Provider selection changed. Start the command again.'); return written; }
  if (cancelled) { ctx.app.notify('Nothing was written.'); return written; }
  await review(ctx, signal, lines, false);
  return written;
}

/** What the add questions offer: the protocol the server speaks, and where it usually is. No provider list: the user names the address. */
const CONNECTIONS = [
  { key: 'openai-chat', label: 'OpenAI-compatible API', description: 'Most cloud providers, OpenRouter, LM Studio, vLLM, LiteLLM', protocol: 'openai-chat', kind: 'generic', address: 'https://' },
  { key: 'anthropic', label: 'Anthropic-compatible API', description: 'An API that speaks the Anthropic Messages protocol', protocol: 'anthropic', kind: 'generic', address: 'https://' },
  { key: 'ollama', label: 'Ollama on this computer', description: 'Local models, no key needed', protocol: 'openai-chat', kind: 'ollama', address: 'http://localhost:11434/v1' },
] as const;

/** The kind an address implies: OpenRouter and Google's OpenAI-compatible API behave differently from a generic server (src/providers kinds). */
export function kindFor(address: string, chosen: string): string {
  const host = originOf(address)?.replace(/^https?:\/\//, '').replace(/:\d+$/, '') ?? '';
  if (chosen === 'ollama') return 'ollama';
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return 'openrouter';
  if (host === 'generativelanguage.googleapis.com') return 'google';
  return 'generic';
}

/** An id and a name for an address: its host without `api.` or `www.` (`api.deepseek.com` -> `deepseek.com`), `ollama` or `local` on this computer, made unique against `taken`. */
export function idFor(address: string, kind: string, taken: readonly string[]): string {
  const host = (originOf(address)?.replace(/^https?:\/\//, '').replace(/:\d+$/, '') ?? '').replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  let base = (local ? (kind === 'ollama' ? 'ollama' : 'local') : host.replace(/^(api|www)\./, '')).toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 40);
  if (base === '') base = 'provider';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Asks one plain line; resolves null on Esc, on a newer wizard or on a run. */
function ask(ctx: AppCommandContext, signal: AbortSignal, step: 'address' | 'model', prompt: string, initial: string): Promise<string | null> {
  return new Promise(resolve => {
    if (signal.aborted || !ctx.app.showText) { resolve(null); return; }
    ctx.app.showText(prompt, initial, value => resolve(signal.aborted || runIsGoing(ctx) ? null : value), step);
  });
}

/** `/provider add` with no arguments, and the first start without a provider: what it speaks, where it is, which model. Then the reviewed write, then /login for its key. */
async function addQuestions(ctx: AppCommandContext, signal: AbortSignal): Promise<void> {
  const { revision, refusal, targets } = readProviderWriteTargets();
  if (refusal) { await review(ctx, signal, [refusal], false); return; }
  const opened = providerSelection();
  const picked = await new Promise<typeof CONNECTIONS[number] | null>(resolve => {
    // showSelect does not call back on Esc: nothing waits on this promise but the questions after it
    ctx.app.showSelect('Add a provider', CONNECTIONS.map(c => ({ key: c.key, label: c.label, description: c.description })), '', item => {
      resolve(CONNECTIONS.find(c => c.key === item.key) ?? null);
    }, 'server');
  });
  if (picked === null || signal.aborted || runIsGoing(ctx)) return;
  const address = await ask(ctx, signal, 'address', 'Address of the API (its base URL, for most servers ending in /v1)', picked.address);
  if (address === null || address === '' || address === picked.address && picked.address === 'https://') { if (address !== null) ctx.app.notify('Nothing was written: no address.'); return; }
  const model = await ask(ctx, signal, 'model', 'Default model id (Enter to choose one later with /model)', '');
  if (model === null) return;
  if (!stillSelected(opened)) { ctx.app.notify('Providers changed. Start /provider add again.'); return; }
  const kind = kindFor(address, picked.kind);
  const id = idFor(address, kind, targets.map(t => t.id));
  const name = id === 'ollama' ? 'Ollama (local)' : id;
  const args = [id, '--name', name, '--url', address, '--protocol', picked.protocol, '--kind', kind, ...(model !== '' ? ['--model', model] : [])];
  if (await write(ctx, signal, 'add', args, revision) && !signal.aborted && !runIsGoing(ctx)) await loginCommand(ctx);
}

async function wizard(ctx: AppCommandContext, signal: AbortSignal, sub: Sub, rest: string[]): Promise<void> {
  if (signal.aborted) return;
  if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; }
  if (!fits()) { ctx.app.notify('Resize to at least 40×10, then reopen the provider wizard.'); return; }
  if (rest.includes('--yes') || rest.includes('--move-key')) {
    ctx.app.notify('Omit --yes and --move-key: answer the questions in Codeep.'); return;
  }
  if (sub === 'import') {
    // App splits on whitespace, not shell quoting. The entire remainder is one local path, including interior spaces.
    const path = rest.join(' ');
    if (!path || path.startsWith('-') || /^(?:[a-z][\w+.-]*:\/\/|[/\\]{2})/i.test(path)) {
      await review(ctx, signal, [GUIDE.import], false); return;
    }
    await write(ctx, signal, sub, [path]); return;
  }
  if ((sub === 'edit' || sub === 'set-url') && rest.length < 2) {
    await review(ctx, signal, [GUIDE[sub], ...(sub === 'edit' ? [defaultProvidersPath()] : [])], false); return;
  }
  if (sub === 'add' && rest.length === 0) return addQuestions(ctx, signal);
  if (sub === 'add' && rest.length === 1 && !rest[0].startsWith('-')) { await review(ctx, signal, [GUIDE.add], false); return; }
  if (!(sub === 'remove' && rest.length === 0)) { await write(ctx, signal, sub, rest); return; }

  const { revision, refusal, targets } = readProviderWriteTargets();
  if (refusal) { await review(ctx, signal, [refusal], false); return; }
  const items = targets.map(({ id, position }) => ({ key: String(position), label: id, description: `#${position}` }));
  if (!items.length) {
    await review(ctx, signal, ['There are no entries with a valid id to remove.', GUIDE[sub]], false); return;
  }
  // showSelect does not call back on Esc. Do not wait on it or hold the provider-change queue while a panel is open.
  let used = false;
  const opened = providerSelection();
  ctx.app.showSelect('Remove a provider', items, '', async item => {
    if (used || signal.aborted) return;
    used = true;
    if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; }
    if (!fits() || !stillSelected(opened)) { ctx.app.notify('Providers changed. Reopen the wizard to review the current file.'); return; }
    if (!items.some(i => i.key === item.key)) return;
    const target = targets.find(t => String(t.position) === item.key);
    if (target) await write(ctx, signal, sub, [target.id, '--position', String(target.position)], revision);
  });
}

/** Pass /provider's args unchanged (starting with the subcommand). False leaves list/use/unknown to providerMenu. */
export async function handleProviderWizard(args: readonly string[], ctx: AppCommandContext): Promise<boolean> {
  const [sub, ...rest] = args;
  if (!Object.hasOwn(GUIDE, sub)) return false;
  sessions.get(ctx.app)?.abort();
  const session = new AbortController();
  sessions.set(ctx.app, session);
  await wizard(ctx, session.signal, sub as Sub, rest);
  return true;
}
