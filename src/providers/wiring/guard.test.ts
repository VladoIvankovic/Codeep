/**
 * The guard of steps 3.3a, 3.3b and 3.3c (A5, B5, C3): no production file outside the oracle set may use the rewired old functions of
 * src/config/providers.ts and src/utils/tokenTracker.ts. The scanner (guard.ts) is tested on text first, so that a guard that
 * cannot see anything cannot pass for a clean tree.
 */
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  countResidualUses, DEFERRED_TO_LATER_STEPS, importsOracleOrHarness, isHarness, isOracle, isProductionFile, KEPT_ON_THE_OLD_MODULE, MOVED_WITH_THE_SWITCH, REWIRED_FUNCTIONS,
  REWIRED_TRACKER_FUNCTIONS, residualMismatches, RESIDUAL_OLD_IDENTITY_NAMES, RESIDUAL_OLD_IDENTITY_USES, scanReexports, scanSource, scanTree, WATCHED,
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
    expect(scan(`import { getProvider, PROVIDERS, getProviderMcpEndpoints } from '../config/providers';`)).toEqual([]); // counted or kept on the old module, not forbidden
    expect(scan(`// reasoningParamsFor was here\nconst note = 'usesMaxCompletionTokens';`)).toEqual([]);
    expect(scan(`import { reasoningParamsFor } from 'some-package/providers';`)).toEqual([]);
  });

  it('the rewired names and the deferred names do not overlap, and every rewired name exists in the module it is watched in', () => {
    const watchedNames = WATCHED.flatMap((w) => w.names);
    expect(watchedNames.filter((n) => DEFERRED_TO_LATER_STEPS.includes(n))).toEqual([]);
    expect(new Set(watchedNames).size).toBe(watchedNames.length);
    for (const w of WATCHED) {
      const source = readFileSync(`${root}${w.module}.ts`, 'utf8');
      // a watched name is a function, or (the switch's moved names) a type or a constant
      for (const name of w.names) expect(source, `${w.module}: ${name}`).toMatch(new RegExp(`export (function|const|type) ${name}\\b`));
    }
    // and the deferred ones are still there, so a name that disappears from the old module is noticed
    const providers = readFileSync(`${root}src/config/providers.ts`, 'utf8');
    for (const name of [...KEPT_ON_THE_OLD_MODULE]) expect(providers, name).toMatch(new RegExp(`export function ${name}\\b`));
    // the two residual identity names are still exported (a function and a constant)
    expect(providers).toMatch(/export function getProvider\b/);
    expect(providers).toMatch(/export const PROVIDERS\b/);
    expect([...RESIDUAL_OLD_IDENTITY_NAMES]).toEqual(['getProvider', 'PROVIDERS']);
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

  it('a type-position import of a name nobody watches is fine (a type of the old module may still be named)', () => {
    expect(scan(`type P = import('../config/providers').ProviderConfig; type G = typeof import('../config/providers').getProviderMcpEndpoints;`)).toEqual([]);
    expect(scan(`type X = import('./other').OpenAIWire;`)).toEqual([]);
  });

  it('a namespace used only for members nobody watches is fine, and so are names that merely look like it', () => {
    expect(scan(`${NS} p.getProvider('x'); p['getProviderMcpEndpoints']('a');`)).toEqual([]);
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

  it('watches exactly these four more names of src/config/providers (and none of them is a name of tokenTracker)', () => {
    for (const name of NAMES) expect(REWIRED_FUNCTIONS, name).toContain(name);
    for (const name of NAMES) expect(REWIRED_TRACKER_FUNCTIONS, name).not.toContain(name);
    // (3.3e added the two address functions, whose names carry `Provider` as well)
    expect(REWIRED_FUNCTIONS.filter((n) => !NAMES.includes(n as never) && /Provider|Dynamic/.test(n)).sort()).toEqual(['getProviderAuthHeader', 'getProviderBaseUrl', 'isFlatFeeProvider']);
  });

  it.each(NAMES)('%s: a named import, an alias, a namespace member, a re-export, a destructured dynamic import', (name) => {
    expect(scan(`import { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { ${name} as x } from '../config/providers.js';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p.${name}('x');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p['${name}']('x');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}: f } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
    // the shape commands.ts had: destructured and never used (a dead name in the pattern still counts)
    expect(scan(`const { ${name}, getProvider } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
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

  it('watches exactly these nine functions and the three names that moved, besides the earlier ones, and none is deferred any more', () => {
    for (const name of NAMES) expect(REWIRED_FUNCTIONS, name).toContain(name);
    expect([...MOVED_WITH_THE_SWITCH]).toEqual(['OpenAIWire', 'OpenAIWireSetting', 'DEFAULT_OPENAI_WIRE_API']);
    const watched = WATCHED.find((w) => w.module === 'src/config/providers')!.names;
    for (const name of [...NAMES, ...MOVED_WITH_THE_SWITCH]) expect(watched, name).toContain(name);
    for (const name of [...NAMES, ...MOVED_WITH_THE_SWITCH]) expect(DEFERRED_TO_LATER_STEPS, name).not.toContain(name);
    // what stays on the old module on purpose is the hosted-tools endpoints (the address functions went in 3.3e)
    expect([...KEPT_ON_THE_OLD_MODULE]).toEqual(['getProviderMcpEndpoints']);
    // REASONING_TIERS and ReasoningTier are the next step's (3.3f) and are NOT watched yet
    expect(watched).not.toContain('REASONING_TIERS');
    expect(watched).not.toContain('ReasoningTier');
  });

  it.each([...NAMES, ...MOVED_WITH_THE_SWITCH])('%s: a named import, an alias, a namespace member, a re-export, a destructured dynamic import', (name) => {
    expect(scan(`import { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { type ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import { ${name} as x } from '../config/providers.js';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p.${name};`).map((v) => v.name)).toEqual([name]);
    expect(scan(`import * as p from '../config/providers'; p['${name}'];`).map((v) => v.name)).toEqual([name]);
    expect(scan(`export { ${name} } from '../config/providers';`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}: f } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
    expect(scan(`const { ${name}, getProvider } = await import('../config/providers');`).map((v) => v.name)).toEqual([name]);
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

  it('REASONING_TIERS / ReasoningTier are still allowed (3.3f)', () => {
    expect(scan(`import { REASONING_TIERS, type ReasoningTier } from '../config/providers';`)).toEqual([]);
  });

  it('on the real tree no production file imports any of them (the table of residual uses is the only thing left of the old catalogue)', () => {
    const { violations } = scanTree(root);
    expect(violations.filter((v) => [...NAMES, ...MOVED_WITH_THE_SWITCH].includes(v.name))).toEqual([]);
  });
});

describe('3.3d: the table of residual uses of the old identity names is updated EXACTLY', () => {
  it('lists config/index.ts (keys, 2) and mcpIntegration.ts (hosted tools, 4), and nothing else: api/index.ts is gone since 3.3e (validateApiKey asks the registry)', () => {
    expect(Object.fromEntries(Object.entries(RESIDUAL_OLD_IDENTITY_USES).map(([file, entry]) => [file, entry.uses]))).toEqual({
      'src/config/index.ts': 2, 'src/utils/mcpIntegration.ts': 4,
    });
  });
  it('the four files that used getProvider for the wire no longer do: setProvider, resolveDelegateModel, resolvePersonalityRuntimeModel, /protocol', () => {
    const { residual } = scanTree(root);
    for (const file of ['src/renderer/commands.ts', 'src/utils/agent.ts', 'src/utils/personalities.ts']) expect(residual, file).not.toHaveProperty([file]);
    expect(residual['src/config/index.ts']).toBe(2);
  });
  it('the reasons of the two remaining entries say what is left and when it goes', () => {
    expect(RESIDUAL_OLD_IDENTITY_USES['src/config/index.ts'].reason).toMatch(/envApiKey/);
    expect(RESIDUAL_OLD_IDENTITY_USES['src/config/index.ts'].reason).toMatch(/3\.4/);
    expect(RESIDUAL_OLD_IDENTITY_USES).not.toHaveProperty(['src/api/index.ts']);
    expect(RESIDUAL_OLD_IDENTITY_USES['src/utils/mcpIntegration.ts'].reason).toMatch(/phases 5 and 6/);
  });
});


// ---------------------------------------------------------------- step 3.3e (V4): the two address functions are forbidden, and nothing is deferred to 3.3e any more

describe('3.3e: getProviderBaseUrl and getProviderAuthHeader are forbidden in production, in every form', () => {
  const scan = (text: string, file = 'src/utils/example.ts') => scanSource(root, file, text);
  const NAMES_3_3E = ['getProviderBaseUrl', 'getProviderAuthHeader'] as const;

  it('are rewired (watched with the others) and no list defers them: the 3.3e list is gone', async () => {
    const watched = WATCHED.find((w) => w.module === 'src/config/providers')!.names;
    for (const name of NAMES_3_3E) {
      expect(REWIRED_FUNCTIONS, name).toContain(name);
      expect(watched, name).toContain(name);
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
