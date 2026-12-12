import { describe, expect, it } from 'vitest';
import { REASONING_TIERS } from './reasoningTiers';
import type { ReasoningTier } from './reasoningTiers';
import { REASONING_TIERS as ORACLE_TIERS } from '../providers/__fixtures__/legacyCatalogue';

describe('reasoningTiers (step 3.3f K7): the tiers moved out of the 3.x catalogue with the same values', () => {
  it('equals the oracle list, in order', () => {
    expect([...REASONING_TIERS]).toEqual([...ORACLE_TIERS]);
    expect(REASONING_TIERS).toEqual(['auto', 'low', 'medium', 'high', 'max']);
  });

  it('is assignable both ways with the oracle type (a tier typed here is accepted where the old one was)', () => {
    const tiers: ReasoningTier[] = [...ORACLE_TIERS];
    const back: typeof ORACLE_TIERS = [...tiers];
    expect(back).toEqual(tiers);
  });
});
