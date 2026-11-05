/**
 * The guard of step 3.3a (A5): no production file outside the oracle set may use the rewired old functions.
 * The scanner (guard.ts) is tested on text first, so that a guard that cannot see anything cannot pass for a clean tree.
 */
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { DEFERRED_TO_LATER_STEPS, isOracle, REWIRED_FUNCTIONS, scanReexports, scanSource, scanTree } from './guard';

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

  it('the rewired names and the deferred names do not overlap, and every rewired name exists in the old module', () => {
    expect(REWIRED_FUNCTIONS.filter((n) => DEFERRED_TO_LATER_STEPS.includes(n))).toEqual([]);
    const old = readFileSync(`${root}src/config/providers.ts`, 'utf8');
    for (const name of REWIRED_FUNCTIONS) expect(old, name).toMatch(new RegExp(`export function ${name}\\b`));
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

describe('the tree', () => {
  it('has no production file outside the oracle set that uses a rewired old function', () => {
    const { scanned, violations } = scanTree(root);
    expect(scanned.length).toBeGreaterThan(100);
    // the callers that were rewired are among the files looked at
    for (const file of ['src/api/index.ts', 'src/utils/agentChat.ts', 'src/utils/taskPlanner.ts', 'src/renderer/commands.ts', 'src/renderer/main.ts']) {
      expect(scanned, file).toContain(file);
    }
    expect(violations).toEqual([]);
  });
});
