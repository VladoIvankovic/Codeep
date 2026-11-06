/**
 * Mutable state the identity corpus (identity.ts) shares with the vi.mock factories of identity.test.ts. It imports nothing,
 * so a factory can load it without pulling in the callers it is mocking around (identity.ts imports them all).
 */

/** What the key-store mock reads: when `on`, `getApiKey(id)` answers from `map` only; otherwise an invented key for everybody except Ollama. */
export const keyState: { on: boolean; map: Record<string, string> } = { on: false, map: {} };

/** What the rate limiter mock counts: how many times a caller asked whether it may send. */
export const rateState = { calls: 0 };
