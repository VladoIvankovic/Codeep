/**
 * The thinking-effort tiers the user can type (`/thinking low`, ...) (Codeep 4.0, phase 3, step 3.3f K7).
 *
 * `ReasoningTier` and `REASONING_TIERS` lived in src/config/providers.ts (the 3.x catalogue, which dies in step 3.7) and move here with the SAME
 * values, as `OpenAIWire` moved to src/config/openaiWire.ts in 3.3d. The old exports stay in that file byte for byte as the oracle of the tests (D1);
 * production imports them from this file, and the guard says so. The tiers are the vocabulary of the CLI's control, not data of a provider (what a
 * provider does with each one is src/providers/reasoning.ts).
 *
 * No import, no state.
 */
export type ReasoningTier = 'auto' | 'low' | 'medium' | 'high' | 'max';

export const REASONING_TIERS: ReasoningTier[] = ['auto', 'low', 'medium', 'high', 'max'];
