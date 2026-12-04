import { config } from '../../config/index';
import { currentProviderSource } from '../../config/providerRegistry';
import { activeRunCount } from '../../config/runTracker';
import type { AppCommandContext } from '../commands';

/** Keep the source identity, not just the id/origin: edits can replace auth, headers or model definitions in place in the file. */
export function providerSelection() {
  return { source: currentProviderSource(), provider: config.get('provider'), protocol: config.get('protocol'), model: config.get('model') };
}
export type ProviderSelection = ReturnType<typeof providerSelection>;

export function stillSelected(was: ProviderSelection): boolean {
  return was.source === currentProviderSource() && was.provider === config.get('provider') && was.protocol === config.get('protocol') && was.model === config.get('model');
}

export const RUN_GOING = 'The provider cannot change during a run: try again when it has finished.';
export const runIsGoing = (ctx: AppCommandContext): boolean => ctx.isAgentRunning() || activeRunCount() > 0;

/** The queue protects changes to the provider choice, including reload/reconciliation. Never acquire it recursively. */
let changes: Promise<void> = Promise.resolve();
let pendingChanges = 0;
/** Includes work queued but not yet started. A new run must not enter halfway through a key or file change. */
export const hasPendingProviderChange = (): boolean => pendingChanges !== 0;
export function queueProviderChange<T>(change: () => Promise<T>): Promise<T> {
  pendingChanges++;
  const next = changes.then(change).finally(() => { pendingChanges--; });
  changes = next.then(() => {}, () => {});
  return next;
}

/** Inside the queue. Read-only pickers can use the installed source during a run; mutations cannot trust a reload that had to be skipped. */
export async function refreshWhileIdle(ctx: AppCommandContext, warnIfBusy = false): Promise<boolean> {
  if (!runIsGoing(ctx)) {
    try { await ctx.refreshProviderFile?.(); }
    catch {
      // App does not await every picker callback. Fail closed without echoing a path or file contents.
      ctx.app.notifyWarn('Could not refresh the providers file. Try the command again.', undefined, 'warning');
      return false;
    }
    if (!runIsGoing(ctx)) return true;
  }
  if (warnIfBusy) ctx.app.notifyWarn(RUN_GOING, undefined, 'warning');
  return false;
}

export const refreshForChange = (ctx: AppCommandContext): Promise<boolean> => refreshWhileIdle(ctx, true);

/** With no file hook, opening a read-only panel doesn't have to wait on an unrelated keychain call. */
export async function openProviderPanel(ctx: AppCommandContext, open: () => void): Promise<void> {
  if (!ctx.refreshProviderFile) { open(); return; }
  await queueProviderChange(async () => {
    if (runIsGoing(ctx) || await refreshWhileIdle(ctx)) open();
  });
}
