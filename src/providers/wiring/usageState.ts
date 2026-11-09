/**
 * Mutable state the usage corpus (usage.ts, step 3.3f V0) shares with the vi.mock factories of usage.test.ts. It imports nothing, so a
 * factory can load it without pulling in the callers it is mocking around (usage.ts imports them all).
 */

/** One call of `recordTokenUsage`: [usage, model, provider, reportedCost] exactly as the caller passed them. */
export type RecordedUsage = unknown[];

export const usageState = {
  /** Every call of recordTokenUsage, in order. */
  calls: [] as RecordedUsage[],
  /** Every call of the native Ollama transport (streamOllamaNativeChat), reduced to what the caller decides. */
  native: [] as Record<string, unknown>[],
  /** The answer of readOpenRouterPreferences: null = none set. */
  prefs: null as null | Record<string, unknown>,
  /** How many times readOpenRouterPreferences was asked. */
  prefsAsked: 0,
  /** When on, every network call (fetch and node:http) fails like a refused connection. */
  failNetwork: false,
};

export function resetUsageState(): void {
  usageState.calls = [];
  usageState.native = [];
  usageState.prefs = null;
  usageState.prefsAsked = 0;
  usageState.failNetwork = false;
}
