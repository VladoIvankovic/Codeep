import { config, loadApiKey, loadStoredApiKey } from '../../config/index';
import { resetModelListCache } from '../../config/modelList';
import { currentProviderSource } from '../../config/providerRegistry';
import { activeRunCount, type RunRoute } from '../../config/runTracker';
import { ApiError } from '../../api/apiError';
import { boundedKeyWait, KEY_WAIT_INTERRUPTED } from '../../utils/boundedKeyWait';
import type { AppCommandContext } from '../commands';
import { say } from './say';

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
/** A native write cannot be cancelled. Once its UI wait expires, fence that provider, not the whole TUI. */
const keyWrites = new Set<string>();
export const hasPendingProviderKeyWrite = (id: string): boolean => keyWrites.has(id);
export const hasQueuedProviderChange = (): boolean => pendingChanges !== 0;
export const hasPendingProviderChange = (id: string): boolean => hasQueuedProviderChange() || hasPendingProviderKeyWrite(id);
export function queueProviderChange<T>(change: () => Promise<T>): Promise<T> {
  pendingChanges++;
  const next = changes.then(change).finally(() => { pendingChanges--; });
  changes = next.then(() => {}, () => {});
  return next;
}

export { PROVIDER_KEY_WAIT_MS } from '../../utils/boundedKeyWait';
export const KEY_READ_TIMEOUT = 'Keychain read timed out. Check the keychain prompt, then retry.';
export const KEY_WRITE_PENDING = 'A key change for this provider is still pending. Choose another provider or wait for the keychain, then retry.';

export function keyChangeAvailable(id: string, ctx: AppCommandContext): boolean {
  if (!keyWrites.has(id)) return true;
  say(ctx, KEY_WRITE_PENDING, 'warning');
  return false;
}

// A repeating health tick or picker retry must not accumulate native reads behind one unanswered prompt.
const reads = new Map<string, { id: string; wait: Promise<boolean | null> }>();
/** true/false: key present/absent. null: stop this command (not an empty key). Never retain key material in the shared wait. */
export async function readProviderKey(id: string, origin: string | null, ctx?: AppCommandContext, storedOnly = false): Promise<boolean | null> {
  if (keyWrites.has(id)) { if (ctx) say(ctx, KEY_WRITE_PENDING, 'warning'); return null; }
  const slot = JSON.stringify([id, origin, storedOnly]);
  let read = reads.get(slot);
  if (!read) {
    const work = (storedOnly ? loadStoredApiKey : loadApiKey)(id, origin).then(key => key !== '', () => false).finally(() => {
      if (reads.get(slot) === read) reads.delete(slot);
    });
    read = { id, wait: boundedKeyWait(work).then(value => value === KEY_WAIT_INTERRUPTED ? null : value) };
    reads.set(slot, read);
  }
  const key = await read.wait;
  if (key === null && ctx) say(ctx, KEY_READ_TIMEOUT, 'warning');
  return key;
}

/** Agent turns retry generic errors. A local conflict needs a user decision, not a delayed automatic send: 409, which is not retried. */
export const routeChanged = (): ApiError =>
  new ApiError('Provider or protocol changed. Choose it in /provider and submit again; this request was not sent.', 409);

/**
 * Route admission of every tracked call (runTracker setRunPreflight). `selected` is the pair chosen in this TUI; `overrideProvider` the provider a call
 * brings of its own (an agent turn, the planner, a sub-agent: pinned when their run started).
 * - A key still being written fences every call to that provider, a pinned one too.
 * - Only a call without its own provider takes the shared selection, and it is refused when another terminal changed the provider or the protocol.
 *   A pinned call keeps its target, so such a switch cannot stop a run halfway.
 */
export function admitRoute(selected: RunRoute, overrideProvider?: string): RunRoute {
  if (keyWrites.has(overrideProvider ?? selected.providerId)) throw new ApiError(KEY_WRITE_PENDING, 409);
  if (overrideProvider === undefined && (config.get('provider') !== selected.providerId || config.get('protocol') !== selected.protocol)) throw routeChanged();
  return selected;
}

export class KeyWriteUnavailable extends Error {
  constructor(readonly timedOut: boolean) { super(KEY_WRITE_PENDING); }
}

/** No selection/UI continuation is attached to the native result after timeout. Keep conflicting sends and writes out until it really settles. */
export async function writeProviderKey<T>(id: string, write: () => Promise<T>): Promise<T> {
  if (keyWrites.has(id)) throw new KeyWriteUnavailable(false);
  keyWrites.add(id);
  // New readers must not share a pre-write snapshot. The key store fences a late cache fill against its own writes.
  for (const [slot, read] of reads) if (read.id === id) reads.delete(slot);
  resetModelListCache(); // invalidate lists already in flight, even if the native change only partly succeeds
  const work = (async () => write())().finally(() => { keyWrites.delete(id); });
  const value = await boundedKeyWait(work);
  if (value === KEY_WAIT_INTERRUPTED) throw new KeyWriteUnavailable(true);
  return value;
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
