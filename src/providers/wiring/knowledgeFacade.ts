/**
 * The one place where the knowledge corpus (knowledge.ts, step 3.3b B0) reaches the functions that answer questions
 * about a model: what it costs, how big its context is, whether its provider is a flat fee.
 *
 * The corpus is recorded from the code at HEAD 1b48926 (before any caller moved) and compared with the code as it is
 * now. The two trees differ in exactly these imports, so this file exists twice: the PRE version
 * (snapshots/v4/phase3/step33b/evidence/knowledgeFacade.pre.ts) is copied over this one by the recorder; the version
 * in the repository is the one that names the modules the callers use today. Everything else the corpus runs is a
 * real caller (`/usage`, `/rewind`, `applyProfile`, the personality functions, `formatModelCost`, the startup of
 * config/index.ts), so a caller that goes back to an old function shows up there; the facade covers only the
 * functions that callers reach through an import this file mirrors.
 */
import { getCacheStats, getCostBreakdown, getSessionStats, formatCostReport } from '../../utils/costReport';
import { contextWindowFor, isFlatFee } from '../../config/providerRegistry';

export const facade = {
  getCostBreakdown: (startIndex?: number): readonly object[] => getCostBreakdown(startIndex),
  getCacheStats: (): object => getCacheStats(),
  getSessionStats: (): object => getSessionStats(),
  formatCostReport: (): string => formatCostReport(),
  contextWindow: (provider: string, model: string): unknown => contextWindowFor(provider, model),
  isFlat: (provider: string): boolean => isFlatFee(provider),
};
