export const PROVIDER_KEY_WAIT_MS = 10_000;
export const KEY_WAIT_INTERRUPTED = Symbol('key wait interrupted');

/** Bound only the storage await. The native operation can still settle after a timeout or abort. */
export async function boundedKeyWait<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | typeof KEY_WAIT_INTERRUPTED> {
  let interrupt!: () => void;
  const interrupted = new Promise<typeof KEY_WAIT_INTERRUPTED>(resolve => { interrupt = () => resolve(KEY_WAIT_INTERRUPTED); });
  const timer = setTimeout(interrupt, PROVIDER_KEY_WAIT_MS);
  timer.unref?.();
  if (signal?.aborted) interrupt();
  else signal?.addEventListener('abort', interrupt, { once: true });
  try {
    return await Promise.race([interrupted, work]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', interrupt);
  }
}
