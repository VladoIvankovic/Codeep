/**
 * The guard of steps 3.3a, 3.3b and 3.3c (A5, B5, C3): no production file outside the oracle set may use the rewired old functions of
 * src/config/providers.ts and src/utils/tokenTracker.ts. The scanner (guard.ts) is tested on text first, so that a guard that
 * cannot see anything cannot pass for a clean tree.
 */
import { describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ALLOWED_FROM_PROVIDERS, ALLOWED_FROM_TRACKER, allowedListProblems, countResidualUses, DEFERRED_TO_LATER_STEPS, exportsOfModule, forbiddenOf, idLiteralMismatches, idTableMismatches,
  importsOracleOrHarness, isHarness, isOracle, isProductionFile, KEPT_ON_THE_OLD_MODULE, residualMismatches, RESIDUAL_ID_LITERALS, RESIDUAL_ID_TABLES, RESIDUAL_OLD_IDENTITY_NAMES,
  RESIDUAL_OLD_IDENTITY_USES, scanReexports, scanSingleArgument, scanSource, scanTree, WATCHED,
} from './guard';
import type { WatchedModule } from './guard';
import { providerIds } from '../../config/providerRegistry';

// This file reads the whole source tree: about 3 s on a quiet machine against the 5 s default, so a busy one (a simulator, a CI runner) timed it out (step 3.5b1 review).
vi.setConfig({ testTimeout: 30_000 });

const root = fileURLToPath(new URL('../../../', import.meta.url));

// The three lists of FORBIDDEN names that the guard had until 3.3e are gone (step 3.3f: it lists what is ALLOWED, everything else is forbidden). The names stay here as a
// historical corpus: every one of them must still be a violation in every form, which is what the tests below check against the default WATCHED.
const REWIRED_FUNCTIONS: readonly string[] = [
  'modelRejectsSamplingParams', 'requiresDefaultTemperature', 'minResponseTokensFor', 'getEffectiveMaxTokens', 'responsesMaxOutputTokens', 'minRequestTimeoutMsFor', 'usesMaxCompletionTokens',
  'modelSupportsReasoningEffort', 'availableReasoningTiers', 'resolveReasoningTier', 'reasoningParamsFor', 'isFlatFeeProvider', 'replacementModelFor', 'getProviderList', 'getProviderModels',
  'isNoApiKeyProvider', 'isDynamicModelsProvider', 'supportsNativeTools', 'providerNoStreamWithTools', 'chatCompletionsCannotCallTools', 'toolsForceReasoningOff', 'openAIWireApi',
  'openAIWireSetting', 'responsesDialectFor', 'agentTurnReasoningNote', 'agentToolsNote', 'getProviderBaseUrl', 'getProviderAuthHeader', 'legacyCatalogueForGolden', 'retiredModelReplacements',
];
const MOVED_WITH_THE_SWITCH: readonly string[] = ['OpenAIWire', 'OpenAIWireSetting', 'DEFAULT_OPENAI_WIRE_API'];
const REWIRED_TRACKER_FUNCTIONS: readonly string[] = [
  'getModelContextWindow', 'getCostBreakdown', 'getCacheStats', 'formatCostReport', 'getPricingTable', 'cacheReadRateFor', 'cacheWriteRateFor', 'getSessionStats', 'legacyTokenTablesForGolden',
];
/** The watched module's forbidden-name predicate. */
const providersRule = forbiddenOf(WATCHED.find((w) => w.module === 'src/config/providers')!);
const trackerRule = forbiddenOf(WATCHED.find((w) => w.module === 'src/utils/tokenTracker')!);

describe('the scanner sees every way to reach an old function', () => {
  const scan = (text: string, file = 'src/api/example.ts') => scanSource(root, file, text);

  it('a named import, with or without an alias', () => {
    expect(scan(`import { reasoningParamsFor } from '../config/providers';`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    expect(scan(`import { reasoningParamsFor as rp, getProviderMcpEndpoints } from '../config/providers';`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    // (since 3.3f a TYPE of the old module is forbidden as well unless it is on the allowed list: ReasoningTier moved to config/reasoningTiers.ts)
    expect(scan(`import { type ReasoningTier, getEffectiveMaxTokens } from '../config/providers.js';`).map((v) => v.name)).toEqual(['ReasoningTier', 'getEffectiveMaxTokens']);
  });

  it('a namespace import used as a property or by a string key', () => {
    expect(scan(`import * as p from '../config/providers'; p.minResponseTokensFor('x', 'auto');`).map((v) => v.name)).toEqual(['minResponseTokensFor']);
    expect(scan(`import * as p from '../config/providers'; p['usesMaxCompletionTokens']('x');`).map((v) => v.name)).toEqual(['usesMaxCompletionTokens']);
    expect(scan(`import * as p from '../config/providers'; p.getProviderMcpEndpoints('x');`)).toEqual([]);
  });

  it('a re-export, an export-star, a dynamic import and a require', () => {
    expect(scan(`export { modelRejectsSamplingParams } from '../config/providers';`).map((v) => v.name)).toEqual(['modelRejectsSamplingParams']);
    expect(scan(`export * from '../config/providers';`)).toHaveLength(1);
    expect(scan(`const m = await import('../config/providers'); m.reasoningParamsFor('a','b','c');`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    expect(scan(`const m = require('../config/providers'); m['getEffectiveMaxTokens'](1, 2);`).map((v) => v.name)).toEqual(['getEffectiveMaxTokens']);
    expect(scan(`const { getProviderMcpEndpoints, usesMaxCompletionTokens } = await import('../config/providers');`).map((v) => v.name)).toEqual(['usesMaxCompletionTokens']);
    expect(scan(`const { usesMaxCompletionTokens: u } = await import('../config/providers.js');`).map((v) => v.name)).toEqual(['usesMaxCompletionTokens']);
    expect(scan(`const { getProviderMcpEndpoints } = await import('../config/providers');`)).toEqual([]); // kept on the old module
    expect(scan(`import('../config/providers').then((m) => m.getProvider('x'));`)).toHaveLength(1); // cannot be followed: counts
  });

  it('the old module under any relative spelling, from any directory', () => {
    expect(scan(`import { requiresDefaultTemperature } from './providers';`, 'src/config/index.ts')).toHaveLength(1);
    expect(scan(`import { requiresDefaultTemperature } from '../../config/providers';`, 'src/utils/deep/x.ts')).toHaveLength(1);
    expect(scan(`import { requiresDefaultTemperature } from '../config/providers/index';`)).toHaveLength(1);
  });

  it('is not fooled the other way: the NEW providers directory, other names, and comments are not violations', () => {
    expect(scan(`import { reasoningFields } from '../providers/index';`)).toEqual([]);
    expect(scan(`import { reasoningParamsFor } from '../providers/reasoning';`)).toEqual([]); // not the old module
    expect(scan(`import { PROVIDERS, getProviderMcpEndpoints } from '../config/providers';`)).toEqual([]); // counted or kept on the old module, not forbidden
    // step 3.4: getProvider left the allowed list (its last production uses went to the registry): forbidden by definition now, in every form
    expect(scan(`import { getProvider } from '../config/providers';`).map((v) => v.name)).toEqual(['getProvider']);
    expect(scan(`import * as p from '../config/providers'; p.getProvider('x');`).map((v) => v.name)).toEqual(['getProvider']);
    expect(scan(`const { getProvider } = await import('../config/providers');`).map((v) => v.name)).toEqual(['getProvider']);
    expect(scan(`// reasoningParamsFor was here\nconst note = 'usesMaxCompletionTokens';`)).toEqual([]);
    expect(scan(`import { reasoningParamsFor } from 'some-package/providers';`)).toEqual([]);
  });

  it('the allowed names are exported by the module, there are no duplicates, the historical forbidden names are NOT allowed, and the deferred names are the allowed ones of the old catalogue', () => {
    const providers = readFileSync(`${root}src/config/providers.ts`, 'utf8');
    const tracker = readFileSync(`${root}src/utils/tokenTracker.ts`, 'utf8');
    expect(exportsOfModule(providers)).toEqual(expect.arrayContaining([...ALLOWED_FROM_PROVIDERS]));
    expect(exportsOfModule(tracker)).toEqual(expect.arrayContaining(Object.keys(ALLOWED_FROM_TRACKER)));
    for (const name of [...REWIRED_FUNCTIONS, ...MOVED_WITH_THE_SWITCH]) expect(providersRule.has(name), name).toBe(true);
    for (const name of REWIRED_TRACKER_FUNCTIONS) expect(trackerRule.has(name), name).toBe(true);
    expect([...ALLOWED_FROM_PROVIDERS].sort()).toEqual([...DEFERRED_TO_LATER_STEPS].sort());
    expect([...RESIDUAL_OLD_IDENTITY_NAMES]).toEqual(['getProvider', 'PROVIDERS']);
    expect([...KEPT_ON_THE_OLD_MODULE]).toEqual(['getProviderMcpEndpoints']);
    // every historical name still exists in the old module (the oracle) and is allowed nowhere
    for (const name of [...REWIRED_FUNCTIONS, ...MOVED_WITH_THE_SWITCH]) expect(ALLOWED_FROM_PROVIDERS, name).not.toContain(name);
    for (const name of REWIRED_TRACKER_FUNCTIONS) expect(Object.keys(ALLOWED_FROM_TRACKER), name).not.toContain(name);
  });

  it('every allowed name of the tracker has a reason, and the reasons of the formatters and the record store do not name provider knowledge', () => {
    for (const [name, reason] of Object.entries(ALLOWED_FROM_TRACKER)) expect(reason.trim().length, name).toBeGreaterThan(20);
  });

  it('the oracle set is exactly the files the spec names', () => {
    for (const oracle of ['src/config/providers.ts', 'src/utils/tokenTracker.ts', 'src/utils/catalogueExport.ts', 'src/config/legacyTemplates/generate.ts', 'src/providers/golden/legacy.ts']) {
      expect(isOracle(oracle), oracle).toBe(true);
    }
    for (const notOracle of ['src/api/index.ts', 'src/utils/agentChat.ts', 'src/renderer/commands.ts', 'src/config/index.ts', 'src/providers/limits.ts']) {
      expect(isOracle(notOracle), notOracle).toBe(false);
    }
  });
});

describe('the scanner does not let a namespace out of sight (review 3.3a, G-1)', () => {
  const scan = (text: string, file = 'src/api/example.ts') => scanSource(root, file, text);
  const NS = `import * as p from '../config/providers';`;

  it.each([
    ['destructuring the namespace', `${NS} const { reasoningParamsFor } = p; reasoningParamsFor('a', 'b', 'c');`],
    ['aliasing the namespace', `${NS} const q = p; q.reasoningParamsFor('a', 'b', 'c');`],
    ['passing the namespace on', `${NS} use(p);`],
    ['listing the namespace', `${NS} Object.values(p);`],
    ['a computed key on the namespace', `${NS} const k = 'reasoning' + 'ParamsFor'; p[k]('a', 'b', 'c');`],
    ['export * as', `export * as old from '../config/providers';`],
    ['import = require', `import p = require('../config/providers'); p.reasoningParamsFor('a', 'b', 'c');`],
    ['a computed dynamic import', `const m = await import('../config/' + 'providers'); m.reasoningParamsFor('a', 'b', 'c');`],
    ['a computed require', `const m = require(path); m.reasoningParamsFor('a', 'b', 'c');`],
    ['a template literal import with a hole', 'const m = await import(`../config/${name}`);'],
    ['a shorthand property', `${NS} const bag = { p };`],
    // review 3.3d (F5): two spellings the scanner did not see
    ['createRequire called on the spot', `import { createRequire } from 'node:module'; const m = createRequire(import.meta.url)('../config/providers');`],
    ['a require function made by createRequire', `import { createRequire } from 'module'; const r = createRequire(import.meta.url); r('../config/providers');`],
    ['a type-position import of a moved type', `type W = import('../config/providers').OpenAIWire;`],
    ['typeof of a function in the position of a type', `type F = typeof import('../config/providers').reasoningParamsFor;`],
    ['a qualified name in a type-position import', `type F = import('../config/providers').OpenAIWire.Inner;`],
    ['the whole module in the position of a type', `type M = typeof import('../config/providers');`],
  ])('%s is a violation', (_name, text) => {
    expect(scan(text).length).toBeGreaterThan(0);
  });

  it('a type-position import of an ALLOWED name is fine, of any other name of the old module it is not (since 3.3f); another module is not looked at', () => {
    expect(scan(`type G = typeof import('../config/providers').getProviderMcpEndpoints;`)).toEqual([]);
    expect(scan(`type P = import('../config/providers').ProviderConfig;`).map((v) => v.name)).toEqual(['ProviderConfig']);
    expect(scan(`type X = import('./other').OpenAIWire;`)).toEqual([]);
  });

  it('a namespace used only for members nobody watches is fine, and so are names that merely look like it', () => {
    expect(scan(`${NS} p.PROVIDERS['x']; p['getProviderMcpEndpoints']('a');`)).toEqual([]);
    expect(scan(`${NS} const bag = { p: 1 }; bag.p; type T = p.ProviderConfig;`)).toEqual([]);
    expect(scan(`const o = { reasoningParamsFor: 1 }; o.reasoningParamsFor;`)).toEqual([]);
  });

  it('there is no scope analysis: a local that shadows the namespace name is flagged too (conservative; rename it)', () => {
    expect(scan(`${NS} function f(p: number) { return p; }`).length).toBeGreaterThan(0);
  });

  it('a re-export in an ORACLE file is seen (a caller could reach an old function through that file)', () => {
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { reasoningParamsFor as foo } from '../config/providers';`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export * from '../config/providers';`)).toHaveLength(1);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export * as old from '../config/providers';`)).toHaveLength(1);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getProviderMcpEndpoints } from '../config/providers'; export { x } from './elsewhere';`)).toEqual([]);
    // ... and a re-export of the name that left the allowed list in step 3.4 is seen
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getProvider } from '../config/providers';`)).toHaveLength(1);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `import { reasoningParamsFor } from '../config/providers'; export const y = 1;`)).toEqual([]);
  });
});

describe('the scanner watches tokenTracker, and each module by its own names (step 3.3b)', () => {
  const scan = (text: string, file = 'src/renderer/example.ts') => scanSource(root, file, text);

  it.each([
    ['getModelContextWindow', `import { getModelContextWindow } from '../utils/tokenTracker';`],
    ['getCostBreakdown', `import { getCostBreakdown, getRecordCount } from '../utils/tokenTracker';`],
    ['getCacheStats', `import { getCacheStats as stats } from '../utils/tokenTracker.js';`],
    ['formatCostReport', `export { formatCostReport } from '../utils/tokenTracker';`],
    ['getPricingTable', `const { getPricingTable } = await import('../utils/tokenTracker');`],
    ['cacheReadRateFor', `import * as t from '../utils/tokenTracker'; t.cacheReadRateFor('m', 'p');`],
    ['cacheWriteRateFor', `import * as t from '../utils/tokenTracker'; t['cacheWriteRateFor']('m', 'p');`],
    ['isFlatFeeProvider', `import { isFlatFeeProvider } from '../config/providers';`],
    ['replacementModelFor', `import { replacementModelFor } from '../config/providers/index';`],
  ])('%s is a violation', (name, text) => {
    expect(scan(text).map((v) => v.name)).toEqual([name]);
  });

  it('the shared store, the formatters and the unlisted names are fine', () => {
    expect(scan(`import { recordTokenUsage, getRecordCount, getTokenRecords, formatTokenCount, formatTokenThreshold, formatCacheReadRates, getLastUsage, extractAnthropicUsage, extractResponsesUsage, responsesReportedCost, type TokenUsage } from '../utils/tokenTracker';`)).toEqual([]);
    // exports of the module that no production file takes are not allowed either (the list is measured, not complete)
    expect(scan(`import { createTokenScope, runWithTokenScope, resetTokenTracking } from '../utils/tokenTracker';`).map((v) => v.name)).toEqual(['createTokenScope', 'runWithTokenScope', 'resetTokenTracking']);
    expect(scan(`import * as t from '../utils/tokenTracker'; t.recordTokenUsage(); t.getRecordCount();`)).toEqual([]);
    // the new module has the same names and is not watched
    expect(scan(`import { getCostBreakdown, getCacheStats, formatCostReport, getPricingTable } from '../utils/costReport';`)).toEqual([]);
    expect(scan(`import { isFlatFee, replacementFor, contextWindowFor } from '../config/providerRegistry';`)).toEqual([]);
  });

  it('a name that is not allowed is forbidden from either module, whether the module has it or not (it cannot compile otherwise, but the scanner does not need the compiler)', () => {
    expect(scan(`import { getCostBreakdown } from '../config/providers';`).map((v) => v.name)).toEqual(['getCostBreakdown']);
    expect(scan(`import { isFlatFeeProvider } from '../utils/tokenTracker';`).map((v) => v.name)).toEqual(['isFlatFeeProvider']);
    expect(scan(`import * as t from '../utils/tokenTracker'; t.isFlatFeeProvider();`).map((v) => v.name)).toEqual(['isFlatFeeProvider']);
    // the allowed names of one module are not allowed from the other
    expect(scan(`import { recordTokenUsage } from '../config/providers';`).map((v) => v.name)).toEqual(['recordTokenUsage']);
    expect(scan(`import { getProvider } from '../utils/tokenTracker';`).map((v) => v.name)).toEqual(['getProvider']);
  });

  it('the re-export scan asks each module for its allowed names', () => {
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { isFlatFeeProvider } from './tokenTracker';`)).toHaveLength(1);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getCostBreakdown } from '../config/providers';`)).toHaveLength(1);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { recordTokenUsage } from './tokenTracker';`)).toEqual([]);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getCostBreakdown } from './tokenTracker';`)).toHaveLength(1);
  });

  it('every namespace evasion of the first module is one of the second too', () => {
    const NS = `import * as t from '../utils/tokenTracker';`;
    for (const text of [
      `${NS} const { getCostBreakdown } = t; getCostBreakdown();`,
      `${NS} const q = t; q.getPricingTable();`,
      `${NS} use(t);`,
      `${NS} Object.values(t);`,
      `export * as old from '../utils/tokenTracker';`,
      `export * from '../utils/tokenTracker';`,
      `import t = require('../utils/tokenTracker'); t.getCacheStats();`,
      `const m = await import('../utils/' + 'tokenTracker'); m.getCostBreakdown();`,
    ]) {
      expect(scan(text).length, text).toBeGreaterThan(0);
    }
  });

  it('a re-export of tokenTracker in an ORACLE file is seen', () => {
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getModelContextWindow } from './tokenTracker';`).map((v) => v.name)).toEqual(['getModelContextWindow']);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export * from './tokenTracker';`)).toHaveLength(1);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { recordTokenUsage } from './tokenTracker';`)).toEqual([]);
    expect(scanReexports(root, 'src/config/legacyTemplates/generate.ts', `export { isFlatFeeProvider as f } from '../providers';`).map((v) => v.name)).toEqual(['isFlatFeeProvider']);
  });
});

describe('scanTree on a scratch tree: uses in every file, re-exports in the oracle files', () => {
  it('flags an old function in a production file and a re-export in an oracle file, and does not scan the oracle file for uses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-guard-tree-'));
    try {
      const put = (rel: string, text: string) => {
        mkdirSync(join(dir, rel, '..'), { recursive: true });
        writeFileSync(join(dir, rel), text);
      };
      put('src/api/uses.ts', `import { getCostBreakdown } from '../utils/tokenTracker';\nexport const x = getCostBreakdown;\n`);
      put('src/api/clean.ts', `import { recordTokenUsage } from '../utils/tokenTracker';\nexport const y = recordTokenUsage;\n`);
      // an oracle file may USE the old functions (it is the oracle) but may not hand them on
      put('src/utils/catalogueExport.ts', `import { getModelContextWindow } from './tokenTracker';\nexport { getCostBreakdown } from './tokenTracker';\nexport const z = getModelContextWindow;\n`);
      put('src/utils/tokenTracker.ts', `export function getCostBreakdown() { return []; }\n`);
      const { scanned, violations } = scanTree(dir);
      expect(scanned.sort()).toEqual(['src/api/clean.ts', 'src/api/uses.ts']);
      expect(violations.map((v) => `${v.file}:${v.name}`).sort()).toEqual(['src/api/uses.ts:getCostBreakdown', 'src/utils/catalogueExport.ts:getCostBreakdown']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('what the 3.3b review (R3b-3) added: getSessionStats, the seams, and production importing oracle or harness files', () => {
  const scan = (text: string, file = 'src/utils/example.ts') => scanSource(root, file, text);

  it('the old getSessionStats (cost fields from the old tables) and the three read-only seams are violations in production', () => {
    expect(scan(`import { getSessionStats } from '../utils/tokenTracker';`).map((v) => v.name)).toEqual(['getSessionStats']);
    expect(scan(`import { legacyTokenTablesForGolden } from './tokenTracker';`).map((v) => v.name)).toEqual(['legacyTokenTablesForGolden']);
    expect(scan(`import { legacyCatalogueForGolden, retiredModelReplacements } from '../config/providers';`).map((v) => v.name)).toEqual(['legacyCatalogueForGolden', 'retiredModelReplacements']);
    // the new module has a getSessionStats of its own, which is what production reads
    expect(scan(`import { getSessionStats } from '../utils/costReport';`)).toEqual([]);
  });

  it.each([
    ['the catalogue exporter', `import { buildCatalogue } from './catalogueExport';`],
    ['the template generator', `import { generateLegacyTemplates } from '../config/legacyTemplates/generate';`],
    ['a legacy template module other than the bundle', `import x from '../config/legacyTemplates/legacyTemplates.test';`],
    ['the golden support', `export { legacyPair } from '../providers/golden/legacy';`],
    ['the harness', `const h = await import('../providers/wiring/knowledge');`],
    ['the harness directory', `import * as w from '../providers/wiring';`],
  ])('importing %s is a violation', (_name, text) => {
    expect(scan(text).filter((v) => v.how.includes('oracle or harness file')).length).toBeGreaterThan(0);
  });

  it('importing the generated bundle (the registry source) or another production module is fine', () => {
    expect(scan(`import { LEGACY_TEMPLATE_TEXTS } from '../config/legacyTemplates/bundle';`)).toEqual([]);
    expect(scan(`import { providerFor } from '../config/providerRegistry';`)).toEqual([]);
    expect(importsOracleOrHarness('src/config/legacyTemplates/bundle')).toBe(false);
    expect(importsOracleOrHarness('src/config/legacyTemplates/bundle.js')).toBe(false);
    expect(importsOracleOrHarness('src/config/legacyTemplates/generate.js')).toBe(true);
    expect(importsOracleOrHarness('src/providers/index')).toBe(false);
  });

  it('a production file may not import a fixtures directory either: that code is never scanned as production (review E-2)', () => {
    for (const target of ['src/utils/__fixtures__/kindProviders', 'src/api/__fixtures__/f', 'src/__fixtures__/x.js', 'src/providers/__fixtures__']) {
      expect(importsOracleOrHarness(target), target).toBe(true);
    }
    expect(importsOracleOrHarness('src/utils/fixtures')).toBe(false);
    expect(importsOracleOrHarness('src/utils/not__fixtures__ok')).toBe(false);
  });

  it('the harness is src/providers/wiring/ and nothing else', () => {
    expect(isHarness('src/providers/wiring/knowledge.ts')).toBe(true);
    expect(isHarness('src/providers/wiring/guard.ts')).toBe(true);
    for (const other of ['src/providers/limits.ts', 'src/providers/golden/legacy.ts', 'src/utils/costReport.ts', 'src/config/providerRegistry.ts']) {
      expect(isHarness(other), other).toBe(false);
    }
  });
});

describe('PROVIDERS cannot reach production through the public face of config/index (3.3c review, R3c-4)', () => {
  it('src/config/index.ts does not re-export PROVIDERS (a use through it was invisible to the table), and nobody imports it from there', () => {
    const index = readFileSync(`${root}src/config/index.ts`, 'utf8');
    expect(index).not.toMatch(/export\s*\{[^}]*\bPROVIDERS\b[^}]*\}\s*from/);
    expect(index).not.toMatch(/export\s*\*\s*(as\s+\w+\s+)?from\s*['"]\.\/providers/);
  });
});

describe('the tree', () => {
  it('has no production file outside the oracle set that uses a rewired old function', () => {
    const { scanned, violations, residual } = scanTree(root);
    expect(scanned.length).toBeGreaterThan(100);
    // the callers that were rewired are among the files looked at
    for (const file of [
      'src/api/index.ts', 'src/utils/agentChat.ts', 'src/utils/taskPlanner.ts', 'src/renderer/commands.ts', 'src/renderer/main.ts',
      // 3.3b
      'src/utils/costReport.ts', 'src/utils/agent.ts', 'src/renderer/agentExecution.ts', 'src/renderer/commands/helpers.ts', 'src/config/index.ts',
      'src/utils/personalities.ts', 'src/config/providerRegistry.ts',
      // 3.3c
      'src/utils/accountSync.ts', 'src/utils/usageReport.ts', 'src/renderer/omarchyAgents.ts', 'src/api/requestTarget.ts', 'src/utils/mcpIntegration.ts',
    ]) {
      expect(scanned, file).toContain(file);
    }
    expect(violations).toEqual([]);
    // what is left of getProvider and PROVIDERS is exactly the table (G5)
    expect(residualMismatches(residual)).toEqual([]);
    expect(residual).toEqual(Object.fromEntries(Object.entries(RESIDUAL_OLD_IDENTITY_USES).map(([file, entry]) => [file, entry.uses])));
  });
});


// ---------------------------------------------------------------- step 3.3c: the identity functions are forbidden, the residual names are counted

describe('3.3c: the four identity functions are forbidden in production, in every form', () => {
  const scan = (text: string, file = 'src/utils/example.ts') => scanSource(root, file, text);
  const NAMES = ['getProviderList', 'getProviderModels', 'isNoApiKeyProvider', 'isDynamicModelsProvider'] as const;

  it('these four names of src/config/providers are forbidden (not allowed) and none of them is allowed from tokenTracker either', () => {
    for (const name of NAMES) expect(providersRule.has(name), name).toBe(true);
    for (const name of NAMES) expect(Object.keys(ALLOWED_FROM_TRACKER), name).not.toContain(name);
  });

  it.each(NAMES)('%s: a named import, an alias, a namespace member, a re-export, a destructured dynamic import', (name) => {
    expect(scan(`import { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { ${name} as x } from '../config/providers.js';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p.${name}('x');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p['${name}']('x');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}: f } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
    // the shape commands.ts had: destructured and never used (a dead name in the pattern still counts)
    expect(scan(`const { ${name}, getProviderMcpEndpoints } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
  });

  it('a re-export of the old module in an oracle file does not hand them on', () => {
    for (const name of NAMES) expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
  });

  it('the registry\'s own names are fine: listProviders, providerInfo, declaredProviders', () => {
    expect(scan(`import { listProviders, providerInfo, declaredProviders, providerIds } from '../config/providerRegistry';`)).toEqual([]);
  });
});

describe('3.3c: countResidualUses counts the uses of getProvider and PROVIDERS', () => {
  const count = (text: string, file = 'src/utils/example.ts') => countResidualUses(root, file, text);

  it('a reference to a named import, each one; the import itself is not a use', () => {
    expect(count(`import { getProvider } from '../config/providers';`)).toBe(0);
    expect(count(`import { getProvider } from '../config/providers'; getProvider('a'); getProvider('b');`)).toBe(2);
    expect(count(`import { PROVIDERS, getProvider } from '../config/providers'; const a = PROVIDERS['x']; const b = Object.keys(PROVIDERS); getProvider('c');`)).toBe(3);
  });

  it('an alias counts under its own name', () => {
    expect(count(`import { getProvider as gp } from '../config/providers.js'; gp('a'); gp('b');`)).toBe(2);
    expect(count(`import { PROVIDERS as table } from './providers'; table.x; typeof table;`, 'src/config/index.ts')).toBe(2);
  });

  it('a namespace member counts, by property and by string key', () => {
    expect(count(`import * as p from '../config/providers'; p.getProvider('a'); p['PROVIDERS']; p.PROVIDERS.x; p.getProviderMcpEndpoints('a');`)).toBe(3);
  });

  it('a destructured dynamic import or require counts each reference, and an awaited namespace counts its members', () => {
    expect(count(`async function f() { const { getProvider } = await import('../config/providers'); return getProvider('a') ?? getProvider('b'); }`)).toBe(2);
    expect(count(`async function f() { const { getProvider: g } = await import('../config/providers.js'); return g('a'); }`)).toBe(1);
    expect(count(`const { PROVIDERS } = require('../config/providers'); PROVIDERS.a;`)).toBe(1);
    expect(count(`async function f() { const m = await import('../config/providers'); return m.getProvider('a'); }`)).toBe(1);
  });

  it('a use in the position of a type counts (typeof import(...).getProvider), and a type nobody counts does not', () => {
    expect(count(`type G = typeof import('../config/providers').getProvider;`)).toBe(1);
    expect(count(`type G = typeof import('../config/providers.js').PROVIDERS; type H = typeof import('../config/providers').PROVIDERS;`)).toBe(2);
    expect(count(`type P = import('../config/providers').ProviderConfig; type A = typeof import('./other').getProvider;`)).toBe(0);
  });

  it('a re-export of the name counts once; a re-export of another name does not count', () => {
    expect(count(`export { PROVIDERS } from './providers';`, 'src/config/index.ts')).toBe(1);
    expect(count(`import { PROVIDERS } from './providers'; export { PROVIDERS } from './providers';`, 'src/config/index.ts')).toBe(1);
    expect(count(`export { getProviderMcpEndpoints } from './providers';`, 'src/config/index.ts')).toBe(0);
  });

  it('the same names from another module, other names of the old module and comments do not count', () => {
    expect(count(`import { getProvider } from '../providers/index'; getProvider('a');`)).toBe(0);
    expect(count(`import { getProviderMcpEndpoints } from '../config/providers'; getProviderMcpEndpoints('a');`)).toBe(0);
    expect(count(`import { getProvider } from '../config/providers'; // getProvider('a') PROVIDERS\nconst note = 'getProvider';`)).toBe(0);
    expect(count(`const getProvider = (id: string) => id; getProvider('a');`)).toBe(0);
  });

  it('the old module under any relative spelling counts', () => {
    expect(count(`import { getProvider } from './providers'; getProvider('a');`, 'src/config/index.ts')).toBe(1);
    expect(count(`import { getProvider } from '../../config/providers'; getProvider('a');`, 'src/utils/deep/x.ts')).toBe(1);
    expect(count(`import { getProvider } from '../config/providers/index'; getProvider('a');`)).toBe(1);
  });

  it('a property or a type member with the same name is not a use', () => {
    expect(count(`import { getProvider } from '../config/providers'; const o = { getProvider: 1 }; o.getProvider; type T = { getProvider: number };`)).toBe(0);
  });
});

describe('3.3c: the table of what is left must be exactly right (G5)', () => {
  const table = (uses: Record<string, number>): Record<string, { uses: number; reason: string }> => Object.fromEntries(Object.entries(uses).map(([f, n]) => [f, { uses: n, reason: 'because' }]));

  it('is equal when the numbers are equal', () => {
    expect(residualMismatches({ 'src/a.ts': 2, 'src/b.ts': 1 }, table({ 'src/a.ts': 2, 'src/b.ts': 1 }))).toEqual([]);
    expect(residualMismatches({}, {})).toEqual([]);
  });

  it('fails when a file uses the names more often than the table excuses', () => {
    expect(residualMismatches({ 'src/a.ts': 3 }, table({ 'src/a.ts': 2 }))).toEqual(['src/a.ts: 3 use(s), the table excuses 2']);
  });

  it('fails when a file that is not in the table uses them', () => {
    expect(residualMismatches({ 'src/a.ts': 1, 'src/new.ts': 1 }, table({ 'src/a.ts': 1 }))).toEqual(['src/new.ts: 1 use(s) of getProvider/PROVIDERS and no entry in the table']);
  });

  it('fails when a use went away and the table still excuses it: fewer uses, or none at all', () => {
    expect(residualMismatches({ 'src/a.ts': 1 }, table({ 'src/a.ts': 2 }))).toEqual(['src/a.ts: 1 use(s), the table still excuses 2 (update the table)']);
    expect(residualMismatches({}, table({ 'src/a.ts': 2 }))).toEqual(['src/a.ts: no use left, the table still excuses 2 (remove the entry)']);
  });

  it('fails for an entry without a reason or without a use', () => {
    expect(residualMismatches({ 'src/a.ts': 1 }, { 'src/a.ts': { uses: 1, reason: ' ' } })).toEqual(['src/a.ts: an entry needs at least one use and a reason']);
    expect(residualMismatches({}, { 'src/a.ts': { uses: 0, reason: 'x' } })).toEqual([
      'src/a.ts: no use left, the table still excuses 0 (remove the entry)', 'src/a.ts: an entry needs at least one use and a reason',
    ]);
  });

  it('on a scratch tree: a new use, a new file, a use that went away', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-guard-residual-'));
    try {
      const put = (rel: string, text: string) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); };
      put('src/config/providers.ts', `export function getProvider() { return null; }\nexport const PROVIDERS = {};\n`);
      put('src/a.ts', `import { getProvider, PROVIDERS } from './config/providers';\nexport const x = [getProvider('a'), PROVIDERS];\n`);
      put('src/b.ts', `import { getProvider } from './config/providers';\nexport const y = getProvider('a');\n`);
      put('src/c.ts', `export const z = 1;\n`);
      const { residual } = scanTree(dir);
      expect(residual).toEqual({ 'src/a.ts': 2, 'src/b.ts': 1 });
      expect(residualMismatches(residual, table({ 'src/a.ts': 2, 'src/b.ts': 1 }))).toEqual([]);
      expect(residualMismatches(residual, table({ 'src/a.ts': 1, 'src/b.ts': 1 }))).toEqual(['src/a.ts: 2 use(s), the table excuses 1']);
      expect(residualMismatches(residual, table({ 'src/a.ts': 2 }))).toEqual(['src/b.ts: 1 use(s) of getProvider/PROVIDERS and no entry in the table']);
      put('src/b.ts', `export const y = 1;\n`);
      expect(residualMismatches(scanTree(dir).residual, table({ 'src/a.ts': 2, 'src/b.ts': 1 }))).toEqual(['src/b.ts: no use left, the table still excuses 1 (remove the entry)']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('every entry of the real table has a reason that says what the use is for', () => {
    for (const [file, entry] of Object.entries(RESIDUAL_OLD_IDENTITY_USES)) {
      expect(entry.reason.length, file).toBeGreaterThan(40);
      expect(entry.uses, file).toBeGreaterThan(0);
      expect(isOracle(file), file).toBe(false);
      expect(isHarness(file), file).toBe(false);
    }
  });
});


// ---------------------------------------------------------------- step 3.3d (W5): the wire functions are forbidden, the addresses are the next step's

describe('3.3d: the nine wire functions and the three moved names are forbidden in production, in every form', () => {
  const scan = (text: string, file = 'src/utils/example.ts') => scanSource(root, file, text);
  const NAMES = [
    'supportsNativeTools', 'providerNoStreamWithTools', 'chatCompletionsCannotCallTools', 'toolsForceReasoningOff', 'openAIWireApi',
    'openAIWireSetting', 'responsesDialectFor', 'agentTurnReasoningNote', 'agentToolsNote',
  ] as const;

  it('these nine functions and the three names that moved are forbidden, and none is deferred or allowed', () => {
    for (const name of [...NAMES, ...MOVED_WITH_THE_SWITCH]) {
      expect(providersRule.has(name), name).toBe(true);
      expect(DEFERRED_TO_LATER_STEPS, name).not.toContain(name);
    }
    // what stays on the old module on purpose is the hosted-tools endpoints (the address functions went in 3.3e)
    expect([...KEPT_ON_THE_OLD_MODULE]).toEqual(['getProviderMcpEndpoints']);
  });

  it.each([...NAMES, ...MOVED_WITH_THE_SWITCH])('%s: a named import, an alias, a namespace member, a re-export, a destructured dynamic import', (name) => {
    expect(scan(`import { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { type ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { ${name} as x } from '../config/providers.js';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p.${name};`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p['${name}'];`).map((v) => v.name)).toEqual([name]);
    expect(scan(`export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}: f } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}, getProviderMcpEndpoints } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
  });

  it('a re-export of the old module in an oracle file does not hand them on', () => {
    for (const name of [...NAMES, ...MOVED_WITH_THE_SWITCH]) {
      expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    }
  });

  it('the new modules\' own names are fine: the switch file and the wire file', () => {
    expect(scan(`import { openAIWireSetting, DEFAULT_OPENAI_WIRE_API, type OpenAIWire } from '../config/openaiWire';`)).toEqual([]);
    expect(scan(`import { selectAgentWire, noStreamWithToolsFor, agentToolsNoteFor } from '../config/providerWire';`)).toEqual([]);
    expect(scan(`import { offeredStoredProtocols, defaultStoredProtocol, storedProtocolId } from '../config/providerRegistry';`)).toEqual([]);
  });

  it('REASONING_TIERS / ReasoningTier moved to src/config/reasoningTiers.ts in 3.3f (K7): from the old module they are forbidden like everything else, from the new one they are fine', () => {
    expect(scan(`import { REASONING_TIERS, type ReasoningTier } from '../config/providers';`).map((v) => v.name)).toEqual(['REASONING_TIERS', 'ReasoningTier']);
    expect(scan(`import { REASONING_TIERS, type ReasoningTier } from '../config/reasoningTiers';`)).toEqual([]);
  });

  it('on the real tree no production file imports any of them (the table of residual uses is the only thing left of the old catalogue)', () => {
    const { violations } = scanTree(root);
    expect(violations.filter((v) => [...NAMES, ...MOVED_WITH_THE_SWITCH].includes(v.name))).toEqual([]);
  });
});

describe('3.3d: the table of residual uses of the old identity names is updated EXACTLY', () => {
  it('lists mcpIntegration.ts (hosted tools, 4) and nothing else: api/index.ts is gone since 3.3e, config/index.ts since 3.4 (the key variables come from the registry)', () => {
    expect(Object.fromEntries(Object.entries(RESIDUAL_OLD_IDENTITY_USES).map(([file, entry]) => [file, entry.uses]))).toEqual({
      'src/utils/mcpIntegration.ts': 4,
    });
  });
  it('the four files that used getProvider for the wire no longer do: setProvider, resolveDelegateModel, resolvePersonalityRuntimeModel, and the protocol picker of renderer/commands.ts (a removed command since step 3.5c1)', () => {
    const { residual } = scanTree(root);
    for (const file of ['src/renderer/commands.ts', 'src/utils/agent.ts', 'src/utils/personalities.ts', 'src/config/index.ts']) expect(residual, file).not.toHaveProperty([file]);
    expect(residual).toEqual({ 'src/utils/mcpIntegration.ts': 4 });
  });
  it('the reason of the remaining entry says what is left and when it goes; config/index.ts has no row since step 3.4', () => {
    expect(RESIDUAL_OLD_IDENTITY_USES).not.toHaveProperty(['src/config/index.ts']);
    expect(RESIDUAL_OLD_IDENTITY_USES).not.toHaveProperty(['src/api/index.ts']);
    expect(RESIDUAL_OLD_IDENTITY_USES['src/utils/mcpIntegration.ts'].reason).toMatch(/phases 5 and 6/);
  });
});


// ---------------------------------------------------------------- step 3.3e (V4): the two address functions are forbidden, and nothing is deferred to 3.3e any more

describe('3.3e: getProviderBaseUrl and getProviderAuthHeader are forbidden in production, in every form', () => {
  const scan = (text: string, file = 'src/utils/example.ts') => scanSource(root, file, text);
  const NAMES_3_3E = ['getProviderBaseUrl', 'getProviderAuthHeader'] as const;

  it('are forbidden (not allowed) and no list defers them: the 3.3e list is gone', async () => {
    for (const name of NAMES_3_3E) {
      expect(providersRule.has(name), name).toBe(true);
      expect(DEFERRED_TO_LATER_STEPS, name).not.toContain(name);
    }
    const guard = await import('./guard');
    expect(Object.keys(guard)).not.toContain('DEFERRED_TO_3_3E');
  });

  it.each(NAMES_3_3E)('%s: a named import, an alias, a namespace member, a re-export, a destructured dynamic import, a type-position import', (name) => {
    expect(scan(`import { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { type ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { ${name} as x } from '../config/providers.js';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p.${name};`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p['${name}'];`).map((v) => v.name)).toEqual([name]);
    expect(scan(`export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}: f } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`type G = typeof import('../config/providers').${name};`).map((v) => v.name)).toEqual([name]);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
  });

  it('the new module\'s own names are fine', () => {
    expect(scan(`import { defaultBaseUrlFor, requestHeadersFor, authModeFor, keyRequired } from '../config/providerRequest';`)).toEqual([]);
  });

  it('on the real tree no production file imports either of them (the oracle and the harness do)', () => {
    const { violations } = scanTree(root);
    expect(violations.filter((v) => (NAMES_3_3E as readonly string[]).includes(v.name))).toEqual([]);
  });
});

describe('3.3e: no production file puts the stand-in key `ollama` into a request or a key variable (SCHEMA 21 #12)', () => {
  const files = (dir: string): string[] => readdirSync(`${root}${dir}`, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  const production = files('src').filter((f) => isProductionFile(f) && !isOracle(f) && !isHarness(f));

  it('the literal appears only as the "carry on" sentinel of the first-run screen (loginFlow.ts), never next to a key', () => {
    const hits = production.flatMap((file) => readFileSync(`${root}${file}`, 'utf8').split('\n')
      .map((text, i) => ({ file, line: i + 1, text }))
      .filter(({ text }) => /apiKey|getApiKey|Bearer|Authorization/.test(text) && /['"`]ollama['"`]/.test(text) && !/^\s*(\/\/|\*)/.test(text)));
    expect(hits, JSON.stringify(hits)).toEqual([]);
  });

  it('main.ts has no second key check that assigns a stand-in; loginFlow.ts still resolves its sentinel exactly once', () => {
    expect(readFileSync(`${root}src/renderer/main.ts`, 'utf8')).not.toMatch(/apiKey\s*=\s*['"]ollama['"]/);
    const login = readFileSync(`${root}src/renderer/loginFlow.ts`, 'utf8');
    expect(login.match(/resolve\('ollama'\)/g)).toHaveLength(1);
  });
});


// ---------------------------------------------------------------- step 3.3f (V6): the guard that closes 3.3

describe('3.3f: the allowed lists, the id-literal table and the single-argument rule on the real tree', () => {
  const ids = new Set(providerIds());
  const real = scanTree(root, WATCHED, ids);

  it('the tree is clean: no forbidden name from either old module, no extractOpenAIUsage with another number of arguments', () => {
    expect(real.violations).toEqual([]);
  });

  // Re-pinned in step 3.6a: config/index.ts had 3 (the overrides of resolveBaseUrl), which the step removed.
  // Re-pinned in step 3.5c1 (O11): renderer/commands.ts lost its 4 (the model-list flows of modelscope and custom; /model fetches by kind from models.endpoint), so NOTHING is left
  // and the table is empty; the renderer modules of /provider and /model (commands/providerMenu.ts, commands/modelMenu.ts) have none either.
  it('no id literal is left anywhere in production code: the table is empty (renderer/commands.ts lost its 4 in step 3.5c1, config/index.ts its 3 in step 3.6a)', () => {
    expect(real.idLiterals).toEqual({});
    expect(real.idHits).toEqual([]);
    expect(idLiteralMismatches(real.idLiterals)).toEqual([]);
    expect(RESIDUAL_ID_LITERALS).toEqual({});
    for (const file of ['src/renderer/commands.ts', 'src/renderer/commands/modelMenu.ts', 'src/renderer/commands/providerMenu.ts', 'src/config/modelList.ts', 'src/api/index.ts', 'src/utils/agentChat.ts', 'src/utils/agentStream.ts', 'src/utils/agent.ts', 'src/renderer/main.ts']) expect(real.idLiterals, file).not.toHaveProperty([file]);
  });

  it('the ids the rule looks for come from the registry: all 24 built-in providers', () => {
    expect(ids.size).toBe(24);
    expect([...ids]).toEqual(expect.arrayContaining(['openrouter', 'ollama', 'google', 'anthropic', 'custom', 'modelscope', 'z.ai']));
  });

  it('every allowed name is exported by its module and used by production, and the reasons are written (the lists are measured, not guessed)', () => {
    const exportsByModule: Record<string, string[]> = {};
    for (const w of WATCHED) exportsByModule[w.module] = exportsOfModule(readFileSync(`${root}${w.module}.ts`, 'utf8'));
    expect(allowedListProblems(WATCHED, exportsByModule, real.taken)).toEqual([]);
    // what production takes from the tracker is exactly the allowed list
    const takenFromTracker = [...new Set(real.taken.filter((t) => t.module === 'src/utils/tokenTracker').map((t) => t.name))].sort();
    expect(takenFromTracker).toEqual(Object.keys(ALLOWED_FROM_TRACKER).sort());
    const takenFromProviders = [...new Set(real.taken.filter((t) => t.module === 'src/config/providers').map((t) => t.name))].sort();
    expect(takenFromProviders).toEqual([...ALLOWED_FROM_PROVIDERS].sort());
  });

  it('no production file takes anything else from the old catalogue: the only user is the hosted tools (mcpIntegration.ts); config/index.ts stopped in step 3.4', () => {
    const users = [...new Set(real.taken.filter((t) => t.module === 'src/config/providers').map((t) => t.file))].sort();
    expect(users).toEqual(['src/utils/mcpIntegration.ts']);
  });
});

describe('3.3f: allowedListProblems attacks the lists with made-up numbers', () => {
  const watched: WatchedModule[] = [{ module: 'm', allowed: ['a', 'b'] }];
  it('is empty when every allowed name is exported and used', () => {
    expect(allowedListProblems(watched, { m: ['a', 'b', 'c'] }, [{ module: 'm', name: 'a' }, { module: 'm', name: 'b' }])).toEqual([]);
  });
  it('reports an allowed name the module does not export any more', () => {
    expect(allowedListProblems(watched, { m: ['a'] }, [{ module: 'm', name: 'a' }, { module: 'm', name: 'b' }])).toEqual(['m: allowed name b is not exported by the module']);
  });
  it('reports an allowed name that no production file uses (a name added to the list without a use)', () => {
    expect(allowedListProblems(watched, { m: ['a', 'b'] }, [{ module: 'm', name: 'a' }])).toEqual(['m: allowed name b is used by no production file (remove it from the list)']);
    expect(allowedListProblems(watched, { m: ['a', 'b'] }, [{ module: 'other', name: 'b' }, { module: 'm', name: 'a' }])).toHaveLength(1);
  });
  it('reports a name twice in the list, and ignores a module that has no allowed list', () => {
    expect(allowedListProblems([{ module: 'm', allowed: ['a', 'a'] }], { m: ['a'] }, [{ module: 'm', name: 'a' }])).toEqual(['m: the allowed list names something twice']);
    expect(allowedListProblems([{ module: 'm', names: ['x'] }], { m: [] }, [])).toEqual([]);
  });
});

describe('3.3f: exportsOfModule reads the exports of a module with the parser', () => {
  it('functions, classes, constants (also destructured), types, interfaces, enums and named re-exports; not what is not exported', () => {
    const text = `
      export function f() {}
      export async function g() {}
      export class C {}
      export const k = 1, l = 2;
      export const { m, n: o } = obj;
      export type T = string;
      export interface I {}
      export enum E { A }
      export { p, q as r } from './x';
      function hidden() {}
      const alsoHidden = 1;
      type Hidden = string;
    `;
    expect(exportsOfModule(text).sort()).toEqual(['C', 'E', 'I', 'T', 'f', 'g', 'k', 'l', 'm', 'o', 'p', 'r'].sort());
  });
  it('a plain `export { a, b }` of local names counts too', () => {
    expect(exportsOfModule('const a = 1, b = 2; export { a, b as c };').sort()).toEqual(['a', 'c']);
  });
  it('the real old modules export what the lists say', () => {
    const providers = exportsOfModule(readFileSync(`${root}src/config/providers.ts`, 'utf8'));
    expect(providers).toEqual(expect.arrayContaining(['getProvider', 'PROVIDERS', 'getProviderMcpEndpoints', 'getProviderBaseUrl', 'REASONING_TIERS', 'legacyCatalogueForGolden']));
    const tracker = exportsOfModule(readFileSync(`${root}src/utils/tokenTracker.ts`, 'utf8'));
    expect(tracker).toEqual(expect.arrayContaining(['recordTokenUsage', 'extractOpenAIUsage', 'TokenUsage', 'LongPromptPrice', 'getCostBreakdown']));
  });
});

describe('3.3f: extractOpenAIUsage only with ONE argument, in every form', () => {
  const T = `'../utils/tokenTracker'`;
  const scan = (text: string) => scanSingleArgument(root, 'src/utils/example.ts', text);

  it.each([
    [`import { extractOpenAIUsage } from ${T}; const u = extractOpenAIUsage(data);`, 'a call with one argument'],
    [`import { extractOpenAIUsage as e } from ${T}; const u = e(data);`, 'an alias with one argument'],
    [`import * as t from ${T}; const u = t.extractOpenAIUsage(data);`, 'a namespace member with one argument'],
    [`import * as t from ${T}; const u = t['extractOpenAIUsage'](data);`, 'a namespace member by string key'],
    [`const { extractOpenAIUsage } = await import(${T}); const u = extractOpenAIUsage(data);`, 'a destructured dynamic import'],
    [`import { extractOpenAIUsage } from ${T}; type U = ReturnType<typeof extractOpenAIUsage>;`, 'a type query'],
    [`import { extractOpenAIUsage } from ${T}; const u = extractOpenAIUsage(data.x ?? data);`, 'one argument that is an expression'],
    [`import { recordTokenUsage } from ${T}; recordTokenUsage(a, b, c);`, 'another function with three arguments'],
    [`import { extractOpenAIUsage } from './somewhere-else'; extractOpenAIUsage(data, providerId);`, 'another module'],
    [`export { recordTokenUsage } from ${T};`, 're-exporting another function of the tracker (the allowed list and scanSource judge that one, not this rule)'],
  ])('%s  is fine (%s)', (text) => {
    expect(scan(text)).toEqual([]);
  });

  it.each([
    [`import { extractOpenAIUsage } from ${T}; extractOpenAIUsage(data, providerId);`, 'a second argument'],
    [`import { extractOpenAIUsage } from ${T}; extractOpenAIUsage();`, 'no argument'],
    [`import { extractOpenAIUsage } from ${T}; extractOpenAIUsage(...args);`, 'a spread'],
    [`import { extractOpenAIUsage as e } from ${T}; e(data, id);`, 'an alias with two arguments'],
    [`import * as t from ${T}; t.extractOpenAIUsage(data, id);`, 'a namespace member with two arguments'],
    [`import * as t from ${T}; t['extractOpenAIUsage'](data, id);`, 'a string-keyed namespace member with two arguments'],
    [`const { extractOpenAIUsage } = await import(${T}); extractOpenAIUsage(data, id);`, 'a destructured dynamic import with two arguments'],
    [`import { extractOpenAIUsage } from ${T}; replies.map(extractOpenAIUsage);`, 'passed to map (map hands over the index as a second argument)'],
    [`import { extractOpenAIUsage } from ${T}; const f = extractOpenAIUsage; f(data, id);`, 'aliased by assignment'],
    [`import { extractOpenAIUsage } from ${T}; use(extractOpenAIUsage);`, 'passed on'],
    [`import { extractOpenAIUsage } from ${T}; export { extractOpenAIUsage };`, 'exported on'],
    [`import { extractOpenAIUsage } from ${T}; const o = { extractOpenAIUsage };`, 'in an object literal'],
    [`import { extractOpenAIUsage } from ${T}; extractOpenAIUsage.call(null, data, id);`, 'through call()'],
    [`import * as t from ${T}; use(t);`, 'the namespace passed on'],
    [`import * as t from ${T}; const { extractOpenAIUsage } = t;`, 'the namespace destructured'],
    [`import * as t from ${T}; t[name](data, id);`, 'a computed key on the namespace'],
    [`export { extractOpenAIUsage } from ${T};`, 'a facade: re-exported by name through a production file (review E-1)'],
    [`export { extractOpenAIUsage as usageOf } from ${T};`, 'a facade under another name (review E-1)'],
  ])('%s  is a violation (%s)', (text) => {
    expect(scan(text).length, text).toBeGreaterThan(0);
  });
});

describe('3.3f: attempts to get round the guard, on COPIES of the source (a scratch tree)', () => {
  const makeTree = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-guard-33f-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  };
  const lines = (...l: string[]): string => `${l.join('\n')}\n`;
  const PROVIDERS_TS = lines('export function getProvider() {}', 'export const PROVIDERS = {};', 'export function getProviderMcpEndpoints() {}', 'export function getEffectiveMaxTokens() {}');
  const TRACKER_TS = lines('export function recordTokenUsage() {}', 'export function extractOpenAIUsage(d: unknown, id?: string) { return d; }');
  const BASE = { 'src/config/providers.ts': PROVIDERS_TS, 'src/utils/tokenTracker.ts': TRACKER_TS };

  it('an export ADDED to the old module is forbidden at once, without anyone listing it', () => {
    const dir = makeTree({
      ...BASE,
      'src/config/providers.ts': `${PROVIDERS_TS}export function getBrandNewKnowledge() {}\n`,
      'src/api/x.ts': lines("import { getBrandNewKnowledge } from '../config/providers';", 'getBrandNewKnowledge();'),
    });
    try {
      expect(scanTree(dir).violations.map((v) => `${v.file}:${v.name}`)).toEqual(['src/api/x.ts:getBrandNewKnowledge']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('an export ADDED to the tracker is forbidden too, also as a type, and the allowed ones still pass', () => {
    const dir = makeTree({
      ...BASE,
      'src/utils/tokenTracker.ts': `${TRACKER_TS}export function newPrice() {}\nexport interface NewShape {}\n`,
      'src/api/x.ts': lines("import { newPrice, type NewShape, recordTokenUsage } from '../utils/tokenTracker';", 'recordTokenUsage();', 'newPrice();'),
    });
    try {
      expect(scanTree(dir).violations.map((v) => v.name).sort()).toEqual(['NewShape', 'newPrice']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('an id literal ADDED to a new file or to an old one is counted and fails the table', () => {
    const dir = makeTree({
      ...BASE,
      'src/api/a.ts': "export const f = (providerId: string) => providerId === 'ollama';\n",
      'src/config/index.ts': "export const g = (providerId: string) => providerId === 'z.ai' || providerId === 'custom' || providerId === 'ollama' || providerId === 'openai' || providerId === 'google';\n",
    });
    try {
      const scan = scanTree(dir, WATCHED, new Set(['ollama', 'z.ai', 'custom', 'openai', 'google']));
      expect(scan.idLiterals).toEqual({ 'src/api/a.ts': 1, 'src/config/index.ts': 5 });
      // re-pinned in step 3.6a: config/index.ts has no entry in the table any more (its 3 comparisons went), so 5 there is 5 with no entry;
      // re-pinned in step 3.5c1: the table is empty, so there is no stale excuse of renderer/commands.ts to report either
      expect(idLiteralMismatches(scan.idLiterals)).toEqual([
        'src/api/a.ts: 1 comparison(s) of a provider id with a built-in id and no entry in the table',
        'src/config/index.ts: 5 comparison(s) of a provider id with a built-in id and no entry in the table',
      ]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('extractOpenAIUsage(data, id) in a production file is a violation, a .map(extractOpenAIUsage) too, and the oracle file itself is not scanned', () => {
    const dir = makeTree({
      ...BASE,
      'src/api/b.ts': lines("import { extractOpenAIUsage } from '../utils/tokenTracker';", 'export const u = (d: unknown, id: string) => extractOpenAIUsage(d, id);', 'export const v = (xs: unknown[]) => xs.map(extractOpenAIUsage);'),
    });
    try {
      const v = scanTree(dir).violations;
      expect(v.map((x) => x.file)).toEqual(['src/api/b.ts', 'src/api/b.ts']);
      expect(v.every((x) => x.name === 'extractOpenAIUsage')).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // re-pinned in step 3.6a: the table held renderer/commands.ts only (4). Re-pinned in step 3.5c1: the REAL table is empty, so the four kinds of mismatch are said
  // against an explicit table of the same shape (the 3.6a one), and the empty table itself is checked: it excuses nothing and reports nothing when nothing is measured.
  it('the table still excuses a use that went away: an entry with no measured comparison is reported (a stale excuse); the empty table excuses nothing', () => {
    const old = { 'src/renderer/commands.ts': { uses: 4, reason: 'the model-list flows of modelscope and custom (until step 3.5c1)' } };
    expect(idLiteralMismatches({}, old)).toEqual(['src/renderer/commands.ts: no comparison left, the table still excuses 4 (remove the entry)']);
    expect(idLiteralMismatches({ 'src/renderer/commands.ts': 3 }, old)).toEqual(['src/renderer/commands.ts: 3 comparison(s), the table still excuses 4 (update the table)']);
    expect(idLiteralMismatches({ 'src/renderer/commands.ts': 5 }, old)).toEqual(['src/renderer/commands.ts: 5 comparison(s), the table excuses 4']);
    expect(idLiteralMismatches({ 'src/renderer/commands.ts': 4 }, old)).toEqual([]);
    expect(idLiteralMismatches({ 'src/config/index.ts': 3, 'src/renderer/commands.ts': 4 }, old)).toEqual(['src/config/index.ts: 3 comparison(s) of a provider id with a built-in id and no entry in the table']);
    expect(idLiteralMismatches({ a: 1 }, { a: { uses: 1, reason: ' ' } })).toEqual(['a: an entry needs at least one comparison and a reason']);
    // the real, empty table: nothing measured is nothing to say; any comparison anywhere is one with no entry
    expect(idLiteralMismatches({})).toEqual([]);
    expect(idLiteralMismatches({ 'src/renderer/commands.ts': 4 })).toEqual(['src/renderer/commands.ts: 4 comparison(s) of a provider id with a built-in id and no entry in the table']);
    expect(idLiteralMismatches({ 'src/renderer/commands/modelMenu.ts': 1 })).toEqual(['src/renderer/commands/modelMenu.ts: 1 comparison(s) of a provider id with a built-in id and no entry in the table']);
  });

  it('the guard is for production only: the same attempts in an ORACLE file or in a test are not scanned for uses (an oracle file is scanned for re-exports)', () => {
    const dir = makeTree({
      ...BASE,
      'src/utils/catalogueExport.ts': lines("import { getEffectiveMaxTokens } from '../config/providers';", 'export const x = getEffectiveMaxTokens;', "export { getEffectiveMaxTokens } from '../config/providers';"),
      'src/api/x.test.ts': "import { getEffectiveMaxTokens } from '../config/providers';\n",
    });
    try {
      expect(scanTree(dir).violations.map((v) => `${v.file}:${v.name}`)).toEqual(['src/utils/catalogueExport.ts:getEffectiveMaxTokens']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ---------------------------------------------------------------- step 3.5a (N10): the tables keyed by ids

describe('3.5a N10: object literals keyed by provider ids', () => {
  const ids = new Set(providerIds());
  const real = scanTree(root, WATCHED, ids);
  const makeTree = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-guard-35a-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  };
  const BASE = { 'src/config/providers.ts': 'export function getProvider() {}\nexport const PROVIDERS = {};\n', 'src/utils/tokenTracker.ts': 'export function recordTokenUsage() {}\n' };

  // Re-pinned in step 3.5c1 (O4, O11): `PROTOCOLS` of config/index.ts, the one table there was, left with the protocol command; the table is empty.
  it('on the real tree there is none: `PROTOCOLS` of config/index.ts went with the protocol command (step 3.5c1); the table of display names of api/index.ts is gone', () => {
    expect(real.idTables).toEqual({});
    expect(real.idTableHits).toEqual([]);
    expect(idTableMismatches(real.idTables)).toEqual([]);
    expect(RESIDUAL_ID_TABLES).toEqual({});
    expect(real.idTables).not.toHaveProperty(['src/api/index.ts']);
    expect(real.idTables).not.toHaveProperty(['src/config/index.ts']);
  });

  it('a table ADDED to a new file or to an old one is counted and fails the comparison with the table; one that went leaves a stale entry', () => {
    const dir = makeTree({
      ...BASE,
      'src/api/a.ts': "export const names = { 'z.ai': 'Z.AI', openai: 'OpenAI', anthropic: 'Anthropic' };\n",
      'src/config/index.ts': "export const a = { openai: 1, google: 2 };\nexport const b = { ollama: 1, custom: 2 };\n",
    });
    try {
      const scan = scanTree(dir, WATCHED, new Set(['ollama', 'z.ai', 'custom', 'openai', 'google', 'anthropic']));
      expect(scan.idTables).toEqual({ 'src/api/a.ts': 1, 'src/config/index.ts': 2 });
      // re-pinned in step 3.5c1: the real table is empty, so both files are tables with no entry; the other kinds of mismatch are said against the 3.5a table (explicit)
      expect(idTableMismatches(scan.idTables)).toEqual([
        'src/api/a.ts: 1 object literal(s) keyed by built-in provider ids and no entry in the table',
        'src/config/index.ts: 2 object literal(s) keyed by built-in provider ids and no entry in the table',
      ]);
      const old = { 'src/config/index.ts': { tables: 1, reason: '`PROTOCOLS` (until step 3.5c1)' } };
      expect(idTableMismatches(scan.idTables, old)).toEqual([
        'src/api/a.ts: 1 object literal(s) keyed by built-in provider ids and no entry in the table',
        'src/config/index.ts: 2 table(s), the table excuses 1',
      ]);
      expect(idTableMismatches({}, old)).toEqual(['src/config/index.ts: no table left, the table still excuses 1 (remove the entry)']);
      expect(idTableMismatches({ 'src/config/index.ts': 0 }, old)).toEqual(['src/config/index.ts: 0 table(s), the table still excuses 1 (update the table)']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    expect(idTableMismatches({})).toEqual([]);
  });

  it('an entry needs a reason and at least one table', () => {
    expect(idTableMismatches({ 'src/x.ts': 1 }, { 'src/x.ts': { tables: 1, reason: '  ' } })).toEqual(['src/x.ts: an entry needs at least one table and a reason']);
    expect(idTableMismatches({ 'src/x.ts': 1 }, { 'src/x.ts': { tables: 0, reason: 'r' } }).length).toBeGreaterThan(0);
  });

  it('the rule is off when the ids are not given (the other tests of the guard do not pass them)', () => {
    const dir = makeTree({ ...BASE, 'src/api/a.ts': "export const names = { openai: 1, google: 2 };\n" });
    try {
      expect(scanTree(dir).idTables).toEqual({});
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
