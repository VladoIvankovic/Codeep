/**
 * The guard of steps 3.3a, 3.3b, 3.3c and 3.3d (A5, B5, C3, W5): no production file outside the oracle set may use the old functions that the
 * callers were rewired away from. It reads the files with the TypeScript parser. It first finds the imports of each WATCHED
 * MODULE (src/config/providers, src/utils/tokenTracker, any relative spelling) and then looks at the NAMES taken from it:
 * `import { a as b }`, `import x = require()`, a re-export (`export { a } from`, `export * from`, `export * as ns from`), a
 * dynamic `import()` or `require()` (a computed specifier cannot be followed and counts), and a namespace (`import * as p`,
 * `const p = await import()`): `p.name` and `p['name']` are checked by name and ANY other use of the namespace (destructuring
 * it, passing it on, aliasing it, `Object.values(p)`) counts, because after that the names are no longer visible. An import in
 * the position of a type (`import('...').OpenAIWire`, `typeof import('...').fn`) is checked by the name it takes, and any use of
 * `createRequire` in production is a violation (nothing here needs it, and what it loads cannot be followed). Oracle files
 * are scanned for re-exports of a watched module too (a re-export there would let a caller reach an old function through a file
 * that is not the old module). What it does NOT see: a function reached through a module that is not a watched one and is not
 * an oracle file. A caller that keeps importing a function this guard does not list (the two address functions of 3.3e, the record
 * store and the formatters of tokenTracker) is not a violation; `getProvider` and `PROVIDERS` are COUNTED, see below.
 *
 * The oracle set is the code the golden test (src/providers/golden) uses as its independent witness until step 3.7:
 * src/config/providers.ts and src/utils/tokenTracker.ts themselves, the legacy templates and their generator, the golden
 * test, scripts/** (outside src) and src/utils/catalogueExport.ts.
 *
 * Round by round: 3.3a rewired the request values (the first list below), 3.3b the knowledge about a model (price, cost, cache
 * rate, context, flat fee, replacement: the second and the added names of the first), 3.3c the identity of a provider (the list,
 * the models of a picker, whether a key is needed, whether the models are fetched: four more names of the first list; the name,
 * the default model and the like were `getProvider` and `PROVIDERS`, see below), 3.3d the wire and the meta (which protocol a request
 * uses, native tools, no-stream, the two notes, the stored protocol and the switch: nine more functions, and three names that moved to
 * src/config/openaiWire.ts), and 3.3e will rewire the addresses, the auth header and the branches by id (DEFERRED_TO_3_3E) and end with a
 * guard for ALL old functions except the ones KEPT_ON_THE_OLD_MODULE names on purpose.
 *
 * `getProvider` and `PROVIDERS` are not forbidden but COUNTED (step 3.3c, G5): what is left of them is a table of file -> number of
 * uses -> reason (RESIDUAL_OLD_IDENTITY_USES). The test fails when a file uses them more often than the table says, when a file
 * that is not in the table uses them, and when a use went away and the table still excuses it, so that an old excuse cannot
 * stay behind. A "use" is a reference to the imported binding (the name, an alias, a destructured dynamic import), a member of
 * a namespace (`ns.getProvider`, `ns['PROVIDERS']`) or a re-export of the name. Reaching the residual names through a namespace
 * that is passed on, destructured or aliased is a violation, as for every other name of the module.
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
  // 3.3c: the list of the pickers (listProviders), the models of a picker (providerInfo(id).models), whether a key is needed
  // (providerInfo(id).noApiKey), whether the models are fetched (providerInfo(id).dynamicModels)
  'getProviderList',
  'getProviderModels',
  'isNoApiKeyProvider',
  'isDynamicModelsProvider',
  // 3.3d: which protocol a request uses (selectAgentWire of src/config/providerWire.ts), native tools, no-stream, the two notes and the predicates
  // under them, the Responses dialect, the switch (src/config/openaiWire.ts)
  'supportsNativeTools',
  'providerNoStreamWithTools',
  'chatCompletionsCannotCallTools',
  'toolsForceReasoningOff',
  'openAIWireApi',
  'openAIWireSetting',
  'responsesDialectFor',
  'agentTurnReasoningNote',
  'agentToolsNote',
  // the read-only seams of step 3.2: the whole old catalogue and the retired map. Oracle and harness use them, production never.
  'legacyCatalogueForGolden',
  'retiredModelReplacements',
];

/**
 * Names of src/config/providers.ts that are not functions and moved with the switch to src/config/openaiWire.ts in 3.3d (H1): the types
 * `OpenAIWire` and `OpenAIWireSetting` and the constant `DEFAULT_OPENAI_WIRE_API`. Production imports them from the new file. They are watched
 * with the functions, so a type import from the old module is as much a violation as a call.
 */
export const MOVED_WITH_THE_SWITCH: readonly string[] = ['OpenAIWire', 'OpenAIWireSetting', 'DEFAULT_OPENAI_WIRE_API'];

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
  { module: 'src/config/providers', names: [...REWIRED_FUNCTIONS, ...MOVED_WITH_THE_SWITCH] },
  { module: 'src/utils/tokenTracker', names: REWIRED_TRACKER_FUNCTIONS },
];

/**
 * The two names of the old catalogue that production code still uses after 3.3d, for what is NOT the identity or the wire of a provider:
 * the addresses and the existence check of validateApiKey (3.3e), the keys' variable names (3.4), the hosted tools (phases 5 and 6).
 * Not forbidden: counted per file (RESIDUAL_OLD_IDENTITY_USES).
 */
export const RESIDUAL_OLD_IDENTITY_NAMES: readonly string[] = ['getProvider', 'PROVIDERS'];

export interface ResidualUse {
  /** How many times the file uses a residual name of src/config/providers (see countResidualUses). */
  uses: number;
  /** What the use is for and when it goes. */
  reason: string;
}

/**
 * The table of step 3.3c (G5): every use of `getProvider` and `PROVIDERS` that is left, per file. The test compares it with what
 * scanTree measures: it must be EXACTLY equal, so the count can neither grow, nor appear in a file that is not listed, nor fall
 * without the table being updated.
 */
export const RESIDUAL_OLD_IDENTITY_USES: Readonly<Record<string, ResidualUse>> = {
  'src/config/index.ts': {
    uses: 2,
    reason: 'envApiKey reads `getProvider(id).envKey` and loadAllApiKeys walks `PROVIDERS` for the same field (keys: step 3.4). setProvider\'s use (the stored protocol) went in step 3.3d, and the public re-export `export { PROVIDERS } from` was DELETED in the 3.3c review (R3c-4): nobody imported it, and a use through it was invisible to this table',
  },
  'src/api/index.ts': {
    uses: 1,
    reason: 'validateApiKey is one request: the existence check, the address, the auth header and the model it asks with come from the old entry together (step 3.3e); only the protocol it goes over is the registry\'s since step 3.3d',
  },
  'src/utils/mcpIntegration.ts': {
    uses: 4,
    reason: 'the hosted tools of Z.AI and MiniMax (MCP endpoints, base URL of the openai protocol): phases 5 and 6, SCHEMA 17',
  },
};

/**
 * 3.3e, the addresses and the auth header: still used by production code on purpose (`resolveBaseUrl`, `snapshotRequestTarget`, `validateApiKey`).
 * They are the next step's, together with the branches by id and the final guard.
 */
export const DEFERRED_TO_3_3E: readonly string[] = ['getProviderBaseUrl', 'getProviderAuthHeader'];

/**
 * What the templates do not carry and the final guard (3.3e) will keep allowing on purpose: the hosted tools (Z.AI MCP
 * endpoints) belong to phases 5 and 6 (SCHEMA 17), and `groupLabel` has no field. `PROVIDERS` is a constant and is not named
 * here, but the 4 uses of it in utils/mcpIntegration.ts are KEPT for the same reason: they stay as a row of
 * RESIDUAL_OLD_IDENTITY_USES, so a 3.3e author who deletes that table because "everything moved" must keep that row.
 */
export const KEPT_ON_THE_OLD_MODULE: readonly string[] = ['getProviderMcpEndpoints'];

/** Every old name production code may still use today (the residual identity names are counted, the others are not looked at). */
export const DEFERRED_TO_LATER_STEPS: readonly string[] = [...RESIDUAL_OLD_IDENTITY_NAMES, ...DEFERRED_TO_3_3E, ...KEPT_ON_THE_OLD_MODULE];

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
    // `import('../config/providers').OpenAIWire`, `typeof import('...').fn`: a type-position import cannot be called, but the moved
    // types are watched and `typeof import(...).fn` names a function
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      const names = moduleOf(node.argument.literal.text);
      if (names) {
        let first: ts.EntityName | undefined = node.qualifier;
        while (first && ts.isQualifiedName(first)) first = first.left;
        if (!first) flag('*', 'a type import of a watched module as a whole');
        else if (names.has(first.text)) flag(first.text, `import('...').${first.text}`);
      }
    }
    // `createRequire(import.meta.url)('../config/providers')`: what it loads cannot be followed
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createRequire') {
      flag('*', 'createRequire: a module loaded through it cannot be followed');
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

/**
 * What differs between the uses measured in the tree and the table (empty when they are exactly equal): a file that uses a
 * residual name more often than it is excused, one that is not in the table at all, and an excuse that no longer matches (the
 * use went away or fell in number, so the table must follow). Pure, so the test can attack it with made-up numbers.
 */
export function residualMismatches(measured: Readonly<Record<string, number>>, table: Readonly<Record<string, ResidualUse>> = RESIDUAL_OLD_IDENTITY_USES): string[] {
  const out: string[] = [];
  for (const [file, uses] of Object.entries(measured)) {
    if (!Object.prototype.hasOwnProperty.call(table, file)) out.push(`${file}: ${uses} use(s) of getProvider/PROVIDERS and no entry in the table`);
    else if (uses > table[file].uses) out.push(`${file}: ${uses} use(s), the table excuses ${table[file].uses}`);
    else if (uses < table[file].uses) out.push(`${file}: ${uses} use(s), the table still excuses ${table[file].uses} (update the table)`);
  }
  for (const file of Object.keys(table)) {
    if (!Object.prototype.hasOwnProperty.call(measured, file)) out.push(`${file}: no use left, the table still excuses ${table[file].uses} (remove the entry)`);
    if (table[file].reason.trim() === '' || table[file].uses < 1) out.push(`${file}: an entry needs at least one use and a reason`);
  }
  return out;
}

const OLD_CATALOGUE: readonly WatchedModule[] = [{ module: 'src/config/providers', names: RESIDUAL_OLD_IDENTITY_NAMES }];

/**
 * How many times one file uses the residual names (`getProvider`, `PROVIDERS`) of the old catalogue: a reference to the imported
 * binding under its own name or an alias (also one destructured from a dynamic import or a require), a member of a namespace of
 * the old module (`ns.getProvider`, `ns['PROVIDERS']`), and a re-export of the name. The import itself is not a use. A namespace
 * that is passed on or destructured is not followed here; scanSource flags it as a violation.
 */
export function countResidualUses(repoRoot: string, fileRel: string, text: string, residual: readonly string[] = RESIDUAL_OLD_IDENTITY_NAMES): number {
  const names = new Set(residual);
  const modules: readonly WatchedModule[] = [{ module: OLD_CATALOGUE[0].module, names: residual }];
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const locals = new Set<string>();
  const namespaces = new Set<string>();
  let uses = 0;
  const isOld = (specifier: string): boolean => watchedModuleFor(repoRoot, fileRel, specifier, modules) !== null;

  const collect = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && isOld(node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) if (names.has((el.propertyName ?? el.name).text)) locals.add(el.name.text);
      }
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) namespaces.add(clause.namedBindings.name.text);
      if (clause?.name) namespaces.add(clause.name.text);
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression) && isOld(node.moduleReference.expression.text)) {
      namespaces.add(node.name.text);
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && isOld(node.moduleSpecifier.text)) {
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) if (names.has((el.propertyName ?? el.name).text)) uses++;
      }
    }
    // `typeof import('../config/providers').getProvider`: a use of the name in the position of a type
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) && isOld(node.argument.literal.text)) {
      let first: ts.EntityName | undefined = node.qualifier;
      while (first && ts.isQualifiedName(first)) first = first.left;
      if (first && names.has(first.text)) uses++;
    }
    if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0]) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        isOld(node.arguments[0].text)) {
      let holder: ts.Node = node.parent;
      if (ts.isAwaitExpression(holder) || ts.isParenthesizedExpression(holder)) holder = holder.parent;
      if (ts.isVariableDeclaration(holder) && ts.isObjectBindingPattern(holder.name)) {
        for (const el of holder.name.elements) {
          const imported = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name;
          if (ts.isIdentifier(imported) && names.has(imported.text) && ts.isIdentifier(el.name)) locals.add(el.name.text);
        }
      } else if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
        namespaces.add(holder.name.text);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  const count = (node: ts.Node): void => {
    // the name inside `export { x } from '...'` is not a reference to a local binding (the re-export was counted when it was met)
    const inReexport = ts.isIdentifier(node) && ts.isExportSpecifier(node.parent) && ts.isExportDeclaration(node.parent.parent.parent) && node.parent.parent.parent.moduleSpecifier !== undefined;
    if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !inReexport && isReference(node)) {
      const parent = node.parent;
      if (locals.has(node.text)) uses++;
      else if (namespaces.has(node.text)) {
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node && names.has(parent.name.text)) uses++;
        else if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteralLike(parent.argumentExpression) && names.has(parent.argumentExpression.text)) uses++;
      }
    }
    ts.forEachChild(node, count);
  };
  if (locals.size > 0 || namespaces.size > 0) count(source);
  return uses;
}

/**
 * Every production file under `<repoRoot>/src` with the violations of those outside the oracle set and the harness, and how often
 * each of them still uses the residual names of the old catalogue (only files that do).
 */
export function scanTree(repoRoot: string, watched: readonly WatchedModule[] = WATCHED): { scanned: string[]; violations: Violation[]; residual: Record<string, number> } {
  const scanned: string[] = [];
  const violations: Violation[] = [];
  const residual: Record<string, number> = {};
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
      const text = readFileSync(full, 'utf8');
      violations.push(...scanSource(repoRoot, rel, text, watched));
      const uses = countResidualUses(repoRoot, rel, text);
      if (uses > 0) residual[rel] = uses;
    }
  };
  walk(join(repoRoot, 'src'));
  return { scanned, violations, residual };
}
