/**
 * The error of an HTTP request the CLI refused or the API answered with a status. Its own file so that src/api/requestTarget.ts, which
 * api/index.ts imports, can throw it without importing api/index.ts back. api/index.ts re-exports it: every importer keeps its path.
 */
import type { RedirectRefusal } from '../config/sameOriginFetch';

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * A redirect of a provider request that Codeep did not follow (step 3.5c2 O2): another origin, a method that would change, no usable Location, too many hops,
 * or any 3xx on a path that follows none. It keeps the real 3xx status and its message is the one sentence of `redirectRefusalSentence`.
 * It is NEVER retried: chat()'s `shouldRetry`, runAgent (before it sorts errors by the digits in their text), the default `shouldRetry` of utils/retry.ts, and the
 * native Ollama transport all stop on it; and the agent turn never sends it to the text-tool fallback (the same request again).
 */
export class RedirectRefusedError extends ApiError {
  constructor(message: string, public readonly refusal: RedirectRefusal) {
    super(message, refusal.status);
    this.name = 'RedirectRefusedError';
  }
}
