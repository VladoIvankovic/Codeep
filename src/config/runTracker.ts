/**
 * When the providers may change under a running request (Codeep 4.0, phase 3, step 3.5b1 O5).
 *
 * A request reads the registry (src/config/providerRegistry.ts) for more than its first step: `runAgent` asks which wire, which limits, which quirks and which kind of provider at EVERY
 * step of a run that lasts many of them (`selectAgentWire` is called per turn), and `chat` reads it from the identity sentence to the error text. If the file were re-read and the source
 * replaced in the middle of such a run, a turn could be built from the old provider and the next one from the new, with the old key. Instead of a snapshot that would have to carry
 * `kind`, `quirks`, the limits and the rest, there is ONE rule: the source of the providers is replaced only when no tracked run is going.
 *
 *   trackRun(fn)              runs `fn` and counts it while it runs (also when it throws, also when it never settles); calls nest, each counts once
 *   activeRunCount()          how many are running now
 *   applyWhenIdle(change)     'applied' when no run is going (the swap happens at once, synchronously), else 'deferred': the swap happens the moment the count falls to 0.
 *                             Only the NEWEST deferred change is kept; an older one is dropped without ever running
 *   cancelDeferredChange()    drops the change that is waiting (the newest request says: keep what is installed)
 *   whenSettled()             resolves when the work that follows an applied swap (`after`: re-selecting the stored provider, refreshing the key cache) is done, or after
 *                             SETTLE_LIMIT_MS at the latest
 *
 * The key cache (memory `api-key-cache`: `getApiKey` reads only the cache) has to be refreshed after a swap, or the first request after it would be sent without a key. For a swap that was
 * DEFERRED nobody is waiting for it, so `trackRun` itself waits for the work of the last swap before it lets the next run start: the first request after a swap always sees the refreshed cache.
 * The wait is bounded (SETTLE_LIMIT_MS): a key store that never answers (a keychain prompt nobody sees) must not hold every later run for ever; after the limit the run goes on, and the
 * follow-up fills the cache whenever it ends (step 3.5b1 review D-2).
 *
 * Nothing here imports the registry, the configuration or the key store: the swap and the follow-up work are given as functions (config/providerFile.ts, config/providerReload.ts), so
 * `agent.ts`, `api/index.ts`, `agentChat.ts` and `taskPlanner.ts` can all import this file without a cycle.
 */

import type { StoredProtocol } from './providerRegistry';

export interface RunRoute {
  readonly providerId: string;
  readonly protocol: StoredProtocol;
}

export interface ProviderChange {
  /** Replaces the source. Synchronous: no request can run between "no run is going" and the swap. */
  readonly swap: () => void;
  /** What has to follow an APPLIED swap (an error here is swallowed: the swap is done, the next request reports what is wrong). */
  readonly after?: () => void | Promise<void>;
}

/** The longest a run, or `whenSettled`, waits for the work that follows a swap. */
export const SETTLE_LIMIT_MS = 30_000;

let active = 0;
let deferred: ProviderChange | null = null;
let settling: Promise<void> | null = null;

/** How many tracked runs are going now. */
export function activeRunCount(): number {
  return active;
}

/** Whether a change is waiting for the count to fall to 0. */
export function hasDeferredChange(): boolean {
  return deferred !== null;
}

/** `after()`, but the caller waits for it at most SETTLE_LIMIT_MS: resolves when it settles (either way), throws or the limit passes. Never rejects. */
function boundedAfter(after: () => void | Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SETTLE_LIMIT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    const done = (): void => { clearTimeout(timer); resolve(); };
    try { Promise.resolve(after()).then(done, done); } catch { done(); }
  });
}

function runAfter(change: ProviderChange): void {
  if (!change.after) return;
  const after = change.after;
  const before = settling;
  const mine: Promise<void> = (async () => {
    if (before !== null) await before;
    await boundedAfter(after); // an error in it is swallowed (the swap is done; see ProviderChange.after), a follow-up that never settles is let go after SETTLE_LIMIT_MS
  })().finally(() => { if (settling === mine) settling = null; });
  settling = mine;
}

function applyNow(change: ProviderChange): void {
  change.swap();
  runAfter(change);
}

/**
 * Replaces the source now when no tracked run is going, else when the last one ends. A newer deferred change replaces an older one (the older never runs).
 * A `swap` that throws is not applied and not retried.
 */
export function applyWhenIdle(change: ProviderChange): 'applied' | 'deferred' {
  if (active === 0) {
    deferred = null;
    applyNow(change);
    return 'applied';
  }
  deferred = change;
  return 'deferred';
}

/** Drops the change that is waiting for the count to fall to 0 (the newest request says: keep what is installed). Returns whether there was one. */
export function cancelDeferredChange(): boolean {
  const had = deferred !== null;
  deferred = null;
  return had;
}

/** Resolves when the work that followed the last applied swap is done (immediately when there is none; at most SETTLE_LIMIT_MS). */
export function whenSettled(): Promise<void> {
  return settling ?? Promise.resolve();
}

// Only the interactive host installs this. It starts its read/swap synchronously
// while idle. Concurrent callers share its outcome; nested turns keep the same registry.
let preflight: (() => Promise<void>) | null = null;
let starting: Promise<void> | null = null;
// File reload is idle-only. Route admission is per call (also overlapping and nested), after any asynchronous waits.
let admitRoute: ((overrideProvider?: string) => RunRoute) | undefined;
export function setRunPreflight(check: (() => Promise<void>) | null, admit?: typeof admitRoute): void {
  preflight = check;
  admitRoute = admit;
}

function release(): void {
  active--;
  if (active !== 0) return;
  starting = null;
  if (deferred !== null) {
    const change = deferred;
    deferred = null;
    try { applyNow(change); } catch { /* a swap that throws is dropped */ }
  }
}

/**
 * Runs `fn` as a tracked run: the source of the providers is not replaced until it (and every other tracked run) has ended. The count goes up synchronously, before `fn`'s first line.
 * It waits for the follow-up work of the last swap first (the key cache), counted as part of the run, so that no swap can slip in between.
 */
export async function trackRun<T>(fn: (route?: RunRoute) => Promise<T> | T, overrideProvider?: string): Promise<T> {
  // A synchronous admission refusal must not increment the count: an already queued provider change owns the idle slot.
  // Keep even a rejected promise until the last waiter releases, so a late caller cannot slip past its failure.
  if (active === 0 && preflight) starting = preflight();
  active++;
  try {
    if (starting !== null) await starting;
    if (settling !== null) await settling;
    // Pass the checked selection to the transport. A second config read could already see another terminal's write.
    return await fn(admitRoute?.(overrideProvider));
  } finally {
    release();
  }
}

/** For tests: forget the count, the deferred change and the pending work. Not for production code. */
export function resetRunTracker(): void {
  preflight = null;
  admitRoute = undefined;
  starting = null;
  active = 0;
  deferred = null;
  settling = null;
}
