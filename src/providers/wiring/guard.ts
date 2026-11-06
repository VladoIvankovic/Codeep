/**
 * The guard of steps 3.3a and 3.3b (A5, B5): no production file outside the oracle set may use the old functions that the
 * callers were rewired away from. It reads the files with the TypeScript parser. It first finds the imports of each WATCHED
 * MODULE (src/config/providers, src/utils/tokenTracker, any relative spelling) and then looks at the NAMES taken from it:
 * `import { a as b }`, `import x = require()`, a re-export (`export { a } from`, `export * from`, `export * as ns from`), a
 * dynamic `import()` or `require()` (a computed specifier cannot be followed and counts), and a namespace (`import * as p`,
 * `const p = await import()`): `p.name` and `p['name']` are checked by name and ANY other use of the namespace (destructuring
 * it, passing it on, aliasing it, `Object.values(p)`) counts, because after that the names are no longer visible. Oracle files
 * are scanned for re-exports of a watched module too (a re-export there would let a caller reach an old function through a file
 * that is not the old module). What it does NOT see: a function reached through a module that is not a watched one and is not
 * an oracle file. A caller that keeps importing a function this guard does not list (the identity functions of 3.3c, the wire
 * functions of 3.3d, the record store and the formatters of tokenTracker) is not a violation.
 *
 * The oracle set is the code the golden test (src/providers/golden) uses as its independent witness until step 3.7:
 * src/config/providers.ts and src/utils/tokenTracker.ts themselves, the legacy templates and their generator, the golden
 * test, scripts/** (outside src) and src/utils/catalogueExport.ts.
 *
 * Round by round: 3.3a rewired the request values (the first list below), 3.3b the knowledge about a model (price, cost, cache
 * rate, context, flat fee, replacement: the second and the added names of the first), 3.3c will rewire the identity of a provider
 * and 3.3d the wire and the meta (the two DEFERRED lists), and 3.3d ends with a guard for ALL old functions except the ones
 * KEPT_ON_THE_OLD_MODULE names on purpose.
 */
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** The functions of src/config/providers.ts that 3.3a (request values) and 3.3b (flat fee, replacement) replaced by src/providers or the registry. */
export const REWIRED_FUNCTIONS: readonly string[] = [
  // 3.3a, A2 and A3: output limits, timeouts, sampling, thinking
  'modelRejectsSamplingParams',
  'requiresDefaultTemperature',
  'minResponseTokensFor',
  'getEffectiveMaxTokens',
  'responsesMaxOutputTokens',
  'minRequestTimeoutMsFor',
  'usesMaxCompletionTokens',
  'modelSupportsReasoningEffort',
  'availableReasoningTiers',
  'resolveReasoningTier',
  'reasoningParamsFor',
  // 3.3b, B3 and B4: flat fee (isFlatFee of the registry), retired models (replacementFor of the registry)
  'isFlatFeeProvider',
  'replacementModelFor',
  // the read-only seams of step 3.2: the whole old catalogue and the retired map. Oracle and harness use them, production never.
  'legacyCatalogueForGolden',
  'retiredModelReplacements',
];

/**
 * The functions of src/utils/tokenTracker.ts that 3.3b replaced by src/utils/costReport.ts (price, cost, cache, report,
 * pricing table) and the registry (context window). The record store of tokenTracker (recordTokenUsage, getTokenRecords,
 * getRecordCount, runWithTokenScope, createTokenScope, resetTokenTracking, getLastUsage) and its formatters (formatTokenCount,
 * formatTokenThreshold, formatCacheReadRates) are shared and are NOT listed. getSessionStats IS listed: its token totals are the
 * store's, but its cost fields (estimatedCost, billableCost, hasFlatFeeUsage) come from the old tables, so a new caller of it
 * would get the old prices (review 3.3b, R3b-3); costReport.getSessionStats is the one production code reads. The read-only
 * seam legacyTokenTablesForGolden (every old table) is listed too.
 */
export const REWIRED_TRACKER_FUNCTIONS: readonly string[] = [
  'getModelContextWindow',
  'getCostBreakdown',
  'getCacheStats',
  'formatCostReport',
  'getPricingTable',
  'cacheReadRateFor',
  'cacheWriteRateFor',
  'getSessionStats',
  'legacyTokenTablesForGolden',
];

/** A module the guard watches and the names of it that production code may no longer use. */
export interface WatchedModule {
  /** Path from the repo root, without extension. */
  module: string;
  names: readonly string[];
}

export const WATCHED: readonly WatchedModule[] = [
  { module: 'src/config/providers', names: REWIRED_FUNCTIONS },
  { module: 'src/utils/tokenTracker', names: REWIRED_TRACKER_FUNCTIONS },
];

/** 3.3c, the identity of a provider: names, lists, defaults, flags. Still used by production code on purpose. */
export const DEFERRED_TO_3_3C: readonly string[] = [
  'getProvider', 'getProviderList', 'getProviderModels', 'isNoApiKeyProvider', 'isDynamicModelsProvider',
];

/** 3.3d, the wire and the meta: protocol choice, native tools, addresses, auth, the two notes. Still used by production code on purpose. */
export const DEFERRED_TO_3_3D: readonly string[] = [
  'supportsNativeTools', 'providerNoStreamWithTools', 'chatCompletionsCannotCallTools', 'toolsForceReasoningOff', 'openAIWireApi',
  'openAIWireSetting', 'responsesDialectFor', 'getProviderBaseUrl', 'getProviderAuthHeader', 'agentTurnReasoningNote', 'agentToolsNote',
];

/**
 * What the templates do not carry and the final guard (3.3d) will keep allowing on purpose: the hosted tools (Z.AI MCP
 * endpoints) belong to phases 5 and 6 (SCHEMA 17), and `groupLabel` has no field.
 */
export const KEPT_ON_THE_OLD_MODULE: readonly string[] = ['getProviderMcpEndpoints'];

/** Every old function production code may still use today. */
export const DEFERRED_TO_LATER_STEPS: readonly string[] = [...DEFERRED_TO_3_3C, ...DEFERRED_TO_3_3D, ...KEPT_ON_THE_OLD_MODULE];

export interface Violation {
  file: string;
  name: string;
  how: string;
}

/** Paths (relative to the repo, forward slashes) that may use the old functions. */
export function isOracle(relPath: string): boolean {
  return (
    relPath === 'src/config/providers.ts' ||
    relPath === 'src/utils/tokenTracker.ts' ||
    relPath === 'src/utils/catalogueExport.ts' ||
    relPath.startsWith('src/config/legacyTemplates/') ||
    relPath.startsWith('src/providers/golden/')
  );
}

/**
 * The harness of the step: the corpora, their allowances, the guard itself. It compares the old code with the new one, so it
 * may read both. Nothing outside it may import it (`importsOracleOrHarness`), and it ships in dist only because package.json
 * `files` cannot say otherwise yet (review 3.3a N-6).
 */
export function isHarness(relPath: string): boolean {
  return relPath.startsWith('src/providers/wiring/');
}

/**
 * Whether a repo-relative import target (without extension) is an oracle file or harness that production code must not
 * import: the catalogue exporter, the legacy templates and their generator (the generated `bundle` is the registry's source and
 * is fine), the golden test support and the harness. The old MODULES (src/config/providers, src/utils/tokenTracker) are not
 * here: they are guarded by name.
 */
export function importsOracleOrHarness(target: string): boolean {
  const base = target.replace(/\.(js|ts)$/, '').replace(/\/index$/, '');
  if (base === 'src/config/legacyTemplates/bundle') return false;
  return base === 'src/utils/catalogueExport' || base === 'src/config/legacyTemplates' || base.startsWith('src/config/legacyTemplates/') ||
    base === 'src/providers/golden' || base.startsWith('src/providers/golden/') || base === 'src/providers/wiring' || base.startsWith('src/providers/wiring/');
}

export function isProductionFile(relPath: string): boolean {
  return /\.tsx?$/.test(relPath) && !/\.test\.tsx?$/.test(relPath) && !/\.d\.ts$/.test(relPath) && !relPath.includes('/__fixtures__/');
}

/** The repo-relative target of a relative specifier (forward slashes), or null for a package name. */
function targetOf(repoRoot: string, fileRel: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  return relative(repoRoot, resolve(dirname(join(repoRoot, fileRel)), specifier)).split('\\').join('/');
}

/** The watched module a relative specifier names (any spelling: with or without extension, as a directory index), or null. */
function watchedModuleFor(repoRoot: string, fileRel: string, specifier: string, watched: readonly WatchedModule[]): WatchedModule | null {
  const target = targetOf(repoRoot, fileRel, specifier);
  if (target === null) return null;
  for (const w of watched) {
    if (target === w.module || target === `${w.module}.js` || target === `${w.module}.ts` || target === `${w.module}/index`) return w;
  }
  return null;
}

/**
 * Whether an identifier that spells a namespace name is a REFERENCE to it: not the name being declared, not the name after
 * a dot, not a property name of an object literal or a type member, and not the left side of a qualified type name.
 */
function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isNamespaceImport(parent) || ts.isImportClause(parent) || ts.isImportEqualsDeclaration(parent)) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isParameter(parent) && parent.name === node) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent) ||
       ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent)) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node)) return false;
  if (ts.isQualifiedName(parent)) return false;
  return true;
}

/** The violations in one file's text. `fileRel` is relative to the repo root; `watched` are the modules and the names of them to look for. */
export function scanSource(repoRoot: string, fileRel: string, text: string, watched: readonly WatchedModule[] = WATCHED): Violation[] {
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Violation[] = [];
  /** Namespace identifier -> the names that are forbidden on it (those of the module it holds). */
  const namespaces = new Map<string, ReadonlySet<string>>();
  const flag = (name: string, how: string) => out.push({ file: fileRel, name, how });
  const moduleOf = (specifier: string): ReadonlySet<string> | null => {
    const found = watchedModuleFor(repoRoot, fileRel, specifier, watched);
    // every import form passes through here with its specifier, so this is also where a production file importing an oracle or
    // harness file is seen (the old MODULES are guarded by name below; these files are guarded by being off limits)
    const target = targetOf(repoRoot, fileRel, specifier);
    if (target !== null && importsOracleOrHarness(target)) flag('*', `imports ${target}, an oracle or harness file`);
    return found ? new Set(found.names) : null;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const names = moduleOf(node.moduleSpecifier.text);
      if (names) {
        const clause = node.importClause;
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            const imported = (el.propertyName ?? el.name).text;
            if (names.has(imported)) flag(imported, el.propertyName ? `import { ${imported} as ${el.name.text} }` : `import { ${imported} }`);
          }
        }
        if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) namespaces.set(clause.namedBindings.name.text, names);
        if (clause?.name) namespaces.set(clause.name.text, names);
      }
    }
    // `import p = require('...')`: does not compile under module ESNext, but nothing else would catch it if it did
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression)) {
      const names = moduleOf(node.moduleReference.expression.text);
      if (names) namespaces.set(node.name.text, names);
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const names = moduleOf(node.moduleSpecifier.text);
      if (names) {
        if (!node.exportClause) flag('*', 'export * from a watched module');
        else if (ts.isNamespaceExport(node.exportClause)) flag('*', `export * as ${node.exportClause.name.text} from a watched module`);
        else if (ts.isNamedExports(node.exportClause)) {
          for (const el of node.exportClause.elements) {
            const exported = (el.propertyName ?? el.name).text;
            if (names.has(exported)) flag(exported, `export { ${exported} } from`);
          }
        }
      }
    }
    if (ts.isCallExpression(node) && node.arguments.length > 0 &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        !ts.isStringLiteralLike(node.arguments[0])) {
      flag('*', `${node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'dynamic import' : 'require call'} with a computed specifier, which cannot be followed`);
    }
    if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const names = isDynamicImport || isRequire ? moduleOf(node.arguments[0].text) : null;
      if (names) {
        const what = isDynamicImport ? 'dynamic import' : 'require call';
        // `const { a, b } = await import(...)` names what is taken; `const ns = await import(...)` is a namespace; anything
        // else cannot be analysed and counts as a violation.
        let holder: ts.Node = node.parent;
        if (ts.isAwaitExpression(holder) || ts.isParenthesizedExpression(holder)) holder = holder.parent;
        if (ts.isVariableDeclaration(holder) && ts.isObjectBindingPattern(holder.name)) {
          for (const el of holder.name.elements) {
            const imported = (el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name);
            if (ts.isIdentifier(imported) && names.has(imported.text)) flag(imported.text, `const { ${imported.text} } = ${what}`);
          }
        } else if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
          namespaces.set(holder.name.text, names);
        } else {
          flag('*', `${what} of a watched module whose use cannot be followed`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (namespaces.size > 0) {
    const uses = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && namespaces.has(node.text) && isReference(node)) {
        const names = namespaces.get(node.text) as ReadonlySet<string>;
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (names.has(parent.name.text)) flag(parent.name.text, `${node.text}.${parent.name.text}`);
        } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
          if (!ts.isStringLiteralLike(parent.argumentExpression)) flag('*', `${node.text}[...] with a computed key`);
          else if (names.has(parent.argumentExpression.text)) flag(parent.argumentExpression.text, `${node.text}['${parent.argumentExpression.text}']`);
        } else {
          flag('*', `the namespace ${node.text} used as a value (destructured, aliased or passed on)`);
        }
      }
      ts.forEachChild(node, uses);
    };
    uses(source);
  }
  return out;
}

/**
 * Re-exports of a watched module in one file (used on the ORACLE files, which `scanSource` is not run on): a re-export there
 * would let a caller reach an old function through a file that is not the old module.
 */
export function scanReexports(repoRoot: string, fileRel: string, text: string, watched: readonly WatchedModule[] = WATCHED): Violation[] {
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Violation[] = [];
  for (const node of source.statements) {
    if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const found = watchedModuleFor(repoRoot, fileRel, node.moduleSpecifier.text, watched);
    if (!found) continue;
    const names = new Set(found.names);
    if (!node.exportClause) out.push({ file: fileRel, name: '*', how: `re-exports everything of ${found.module}` });
    else if (ts.isNamespaceExport(node.exportClause)) out.push({ file: fileRel, name: '*', how: `export * as ${node.exportClause.name.text} of ${found.module}` });
    else for (const el of node.exportClause.elements) {
      const exported = (el.propertyName ?? el.name).text;
      if (names.has(exported)) out.push({ file: fileRel, name: exported, how: `re-exports ${exported}` });
    }
  }
  return out;
}

/** Every production file under `<repoRoot>/src` with the violations of those outside the oracle set and the harness. */
export function scanTree(repoRoot: string, watched: readonly WatchedModule[] = WATCHED): { scanned: string[]; violations: Violation[] } {
  const scanned: string[] = [];
  const violations: Violation[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== 'node_modules') walk(full);
        continue;
      }
      const rel = relative(repoRoot, full).split('\\').join('/');
      if (!isProductionFile(rel)) continue;
      if (isOracle(rel) || isHarness(rel)) {
        violations.push(...scanReexports(repoRoot, rel, readFileSync(full, 'utf8'), watched));
        continue;
      }
      scanned.push(rel);
      violations.push(...scanSource(repoRoot, rel, readFileSync(full, 'utf8'), watched));
    }
  };
  walk(join(repoRoot, 'src'));
  return { scanned, violations };
}
