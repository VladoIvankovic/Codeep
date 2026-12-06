import { moveApiKeySlot } from '../../config/index';
import { defaultProvidersPath } from '../../config/providerFile';
import { BUILT_IN_SOURCE, DISPLAY_ORDER } from '../../config/providerRegistry';
import { safeText } from '../../providers/index';
import { PROVIDER_USAGE, readProviderWriteTargets, runProviderCommand, type ProviderIO } from '../../utils/providerCommand';
import type { ConfirmOptions } from '../App';
import type { AppCommandContext } from '../commands';
import { wrapWords } from '../components/LoginPanel';
import { KEY_WRITE_PENDING, KeyWriteUnavailable, hasPendingProviderKeyWrite, providerSelection, queueProviderChange, RUN_GOING, runIsGoing, stillSelected, writeProviderKey } from './providerCommandState';

const GUIDE = {
  add: 'Restore a bundled template with /provider add, or copy one with /provider add <new-id>. For a custom provider: /provider add <id> --name <name> --url <address>. Give keys only to /login.',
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

async function write(ctx: AppCommandContext, signal: AbortSignal, sub: Sub, rest: string[], expectedRevision?: string | null): Promise<void> {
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

  if (signal.aborted) return;
  if (runIsGoing(ctx)) { ctx.app.notifyWarn(written ? 'File saved. Open /provider when idle to reload.' : RUN_GOING, undefined, 'warning'); return; }
  if (!written && changed()) { ctx.app.notify('Provider selection changed. Start the command again.'); return; }
  if (cancelled) { ctx.app.notify('Nothing was written.'); return; }
  await review(ctx, signal, lines, false);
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
    return write(ctx, signal, sub, [path]);
  }
  if ((sub === 'edit' || sub === 'set-url') && rest.length < 2) {
    await review(ctx, signal, [GUIDE[sub], ...(sub === 'edit' ? [defaultProvidersPath()] : [])], false); return;
  }
  const templateMenu = sub === 'add' && (rest.length === 0 || (rest.length === 1 && !rest[0].startsWith('-')));
  if (!templateMenu && !(sub === 'remove' && rest.length === 0)) return write(ctx, signal, sub, rest);

  const { revision, refusal, targets } = readProviderWriteTargets();
  if (refusal) { await review(ctx, signal, [refusal], false); return; }
  const items = templateMenu
    ? DISPLAY_ORDER.filter(id => rest.length || !targets.some(target => target.id === id))
      .map(id => ({ key: id, label: BUILT_IN_SOURCE.get(id)?.name ?? id, description: id }))
    : targets.map(({ id, position }) => ({ key: String(position), label: id, description: `#${position}` }));
  if (!items.length) {
    await review(ctx, signal, [templateMenu ? 'All bundled templates are already present.' : 'There are no entries with a valid id to remove.', GUIDE[sub]], false); return;
  }
  // showSelect does not call back on Esc. Do not wait on it or hold the provider-change queue while a panel is open.
  let used = false;
  const opened = providerSelection();
  ctx.app.showSelect(templateMenu ? 'Add from a bundled template' : 'Remove a provider', items, '', async item => {
    if (used || signal.aborted) return;
    used = true;
    if (runIsGoing(ctx)) { ctx.app.notifyWarn(RUN_GOING, undefined, 'warning'); return; }
    if (!fits() || !stillSelected(opened)) { ctx.app.notify('Providers changed. Reopen the wizard to review the current file.'); return; }
    if (!items.some(i => i.key === item.key)) return;
    if (templateMenu) await write(ctx, signal, sub, ['--template', item.key, ...rest], revision);
    else {
      const target = targets.find(t => String(t.position) === item.key);
      if (target) await write(ctx, signal, sub, [target.id, '--position', String(target.position)], revision);
    }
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
