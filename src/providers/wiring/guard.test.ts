/**
 * The guard of steps 3.3a and 3.3b (A5, B5): no production file outside the oracle set may use the rewired old functions of
 * src/config/providers.ts and src/utils/tokenTracker.ts. The scanner (guard.ts) is tested on text first, so that a guard that
 * cannot see anything cannot pass for a clean tree.
 */
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFERRED_TO_3_3C, DEFERRED_TO_3_3D, DEFERRED_TO_LATER_STEPS, importsOracleOrHarness, isHarness, isOracle, KEPT_ON_THE_OLD_MODULE, REWIRED_FUNCTIONS,
  REWIRED_TRACKER_FUNCTIONS, scanReexports, scanSource, scanTree, WATCHED,
} from './guard';

const root = fileURLToPath(new URL('../../../', import.meta.url));

describe('the scanner sees every way to reach an old function', () => {
  const scan = (text: string, file = 'src/api/example.ts') => scanSource(root, file, text);

  it('a named import, with or without an alias', () => {
    expect(scan(`import { reasoningParamsFor } from '../config/providers';`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    expect(scan(`import { reasoningParamsFor as rp, getProvider } from '../config/providers';`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    expect(scan(`import { type ReasoningTier, getEffectiveMaxTokens } from '../config/providers.js';`).map((v) => v.name)).toEqual(['getEffectiveMaxTokens']);
  });

  it('a namespace import used as a property or by a string key', () => {
    expect(scan(`import * as p from '../config/providers'; p.minResponseTokensFor('x', 'auto');`).map((v) => v.name)).toEqual(['minResponseTokensFor']);
    expect(scan(`import * as p from '../config/providers'; p['usesMaxCompletionTokens']('x');`).map((v) => v.name)).toEqual(['usesMaxCompletionTokens']);
    expect(scan(`import * as p from '../config/providers'; p.getProvider('x');`)).toEqual([]);
  });

  it('a re-export, an export-star, a dynamic import and a require', () => {
    expect(scan(`export { modelRejectsSamplingParams } from '../config/providers';`).map((v) => v.name)).toEqual(['modelRejectsSamplingParams']);
    expect(scan(`export * from '../config/providers';`)).toHaveLength(1);
    expect(scan(`const m = await import('../config/providers'); m.reasoningParamsFor('a','b','c');`).map((v) => v.name)).toEqual(['reasoningParamsFor']);
    expect(scan(`const m = require('../config/providers'); m['getEffectiveMaxTokens'](1, 2);`).map((v) => v.name)).toEqual(['getEffectiveMaxTokens']);
    expect(scan(`const { getProvider, usesMaxCompletionTokens } = await import('../config/providers');`).map((v) => v.name)).toEqual(['usesMaxCompletionTokens']);
    expect(scan(`const { usesMaxCompletionTokens: u } = await import('../config/providers.js');`).map((v) => v.name)).toEqual(['usesMaxCompletionTokens']);
    expect(scan(`const { getProvider } = await import('../config/providers');`)).toEqual([]); // not rewired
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
    expect(scan(`import { getProvider, isNoApiKeyProvider, supportsNativeTools } from '../config/providers';`)).toEqual([]);
    expect(scan(`// reasoningParamsFor was here\nconst note = 'usesMaxCompletionTokens';`)).toEqual([]);
    expect(scan(`import { reasoningParamsFor } from 'some-package/providers';`)).toEqual([]);
  });

  it('the rewired names and the deferred names do not overlap, and every rewired name exists in the module it is watched in', () => {
    const watchedNames = WATCHED.flatMap((w) => w.names);
    expect(watchedNames.filter((n) => DEFERRED_TO_LATER_STEPS.includes(n))).toEqual([]);
    expect(new Set(watchedNames).size).toBe(watchedNames.length);
    for (const w of WATCHED) {
      const source = readFileSync(`${root}${w.module}.ts`, 'utf8');
      for (const name of w.names) expect(source, `${w.module}: ${name}`).toMatch(new RegExp(`export function ${name}\\b`));
    }
    // and the deferred ones are still there, so a name that disappears from the old module is noticed
    const providers = readFileSync(`${root}src/config/providers.ts`, 'utf8');
    for (const name of [...DEFERRED_TO_3_3C, ...DEFERRED_TO_3_3D, ...KEPT_ON_THE_OLD_MODULE]) expect(providers, name).toMatch(new RegExp(`export function ${name}\\b`));
  });

  it('3.3b watches exactly the functions it replaced: seven of tokenTracker plus getSessionStats and the table seam, and flat fee, replacement and the two seams of providers', () => {
    expect([...REWIRED_TRACKER_FUNCTIONS].sort()).toEqual(['cacheReadRateFor', 'cacheWriteRateFor', 'formatCostReport', 'getCacheStats', 'getCostBreakdown', 'getModelContextWindow', 'getPricingTable', 'getSessionStats', 'legacyTokenTablesForGolden']);
    expect(REWIRED_FUNCTIONS).toContain('legacyCatalogueForGolden');
    expect(REWIRED_FUNCTIONS).toContain('retiredModelReplacements');
    expect(REWIRED_FUNCTIONS).toContain('isFlatFeeProvider');
    expect(REWIRED_FUNCTIONS).toContain('replacementModelFor');
    // the record store and the formatters stay shared (getSessionStats is NOT among them: its cost fields come from the old tables)
    for (const shared of ['recordTokenUsage', 'getRecordCount', 'getTokenRecords', 'runWithTokenScope', 'formatTokenCount', 'getLastUsage']) {
      expect(REWIRED_TRACKER_FUNCTIONS, shared).not.toContain(shared);
    }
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
  ])('%s is a violation', (_name, text) => {
    expect(scan(text).length).toBeGreaterThan(0);
  });

  it('a namespace used only for members nobody watches is fine, and so are names that merely look like it', () => {
    expect(scan(`${NS} p.getProvider('x'); p['getProviderList']();`)).toEqual([]);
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
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getProvider } from '../config/providers'; export { x } from './elsewhere';`)).toEqual([]);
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
    expect(scan(`import { recordTokenUsage, getRecordCount, getTokenRecords, formatTokenCount, formatTokenThreshold, formatCacheReadRates, getLastUsage, createTokenScope, runWithTokenScope } from '../utils/tokenTracker';`)).toEqual([]);
    expect(scan(`import * as t from '../utils/tokenTracker'; t.recordTokenUsage(); t.getRecordCount();`)).toEqual([]);
    // the new module has the same names and is not watched
    expect(scan(`import { getCostBreakdown, getCacheStats, formatCostReport, getPricingTable } from '../utils/costReport';`)).toEqual([]);
    expect(scan(`import { isFlatFee, replacementFor, contextWindowFor } from '../config/providerRegistry';`)).toEqual([]);
  });

  it('a name is watched on the module it belongs to: a tokenTracker name from providers.ts (or the reverse) is not the old function', () => {
    expect(scan(`import { getCostBreakdown } from '../config/providers';`)).toEqual([]);
    expect(scan(`import { isFlatFeeProvider } from '../utils/tokenTracker';`)).toEqual([]);
    expect(scan(`import * as t from '../utils/tokenTracker'; t.isFlatFeeProvider();`)).toEqual([]);
  });

  it('the re-export scan also asks each module for ITS names only', () => {
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { isFlatFeeProvider } from './tokenTracker';`)).toEqual([]);
    expect(scanReexports(root, 'src/utils/catalogueExport.ts', `export { getCostBreakdown } from '../config/providers';`)).toEqual([]);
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

  it('the harness is src/providers/wiring/ and nothing else', () => {
    expect(isHarness('src/providers/wiring/knowledge.ts')).toBe(true);
    expect(isHarness('src/providers/wiring/guard.ts')).toBe(true);
    for (const other of ['src/providers/limits.ts', 'src/providers/golden/legacy.ts', 'src/utils/costReport.ts', 'src/config/providerRegistry.ts']) {
      expect(isHarness(other), other).toBe(false);
    }
  });
});

describe('the tree', () => {
  it('has no production file outside the oracle set that uses a rewired old function', () => {
    const { scanned, violations } = scanTree(root);
    expect(scanned.length).toBeGreaterThan(100);
    // the callers that were rewired are among the files looked at
    for (const file of [
      'src/api/index.ts', 'src/utils/agentChat.ts', 'src/utils/taskPlanner.ts', 'src/renderer/commands.ts', 'src/renderer/main.ts',
      // 3.3b
      'src/utils/costReport.ts', 'src/utils/agent.ts', 'src/renderer/agentExecution.ts', 'src/renderer/commands/helpers.ts', 'src/config/index.ts',
      'src/utils/personalities.ts', 'src/config/providerRegistry.ts',
    ]) {
      expect(scanned, file).toContain(file);
    }
    expect(violations).toEqual([]);
  });
});
