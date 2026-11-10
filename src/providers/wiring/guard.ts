/**
 * The guard that closes step 3.3 (steps 3.3a to 3.3f). In its final state it says four things about the production code of the CLI (every .ts file under src/ that
 * is not an oracle file, not the harness in src/providers/wiring/ and not a test); it reads the files with the TypeScript parser.
 *
 * 1. The old tables are not read. Two modules are WATCHED: src/config/providers.ts (the 3.x catalogue of providers) and src/utils/tokenTracker.ts (its price, cache and
 *    context tables). For each, a list of ALLOWED names says what production may still take from it (ALLOWED_FROM_PROVIDERS, ALLOWED_FROM_TRACKER); every other
 *    export of the module is forbidden BY DEFINITION, also an export added to the old module later. The allowed lists are measured from the production code and
 *    each name has its reason; the test fails when an allowed name is not exported by the module any more or no production file uses it. All the ways in are
 *    followed: `import { a as b }`, a type import, a re-export (`export { a } from`, `export *`, `export * as ns`), `import x = require()`, a dynamic `import()` or
 *    `require()` (a computed specifier cannot be followed and counts), a namespace (`import * as p`, `const p = await import()`: `p.name` and `p['name']` are checked
 *    by name and ANY other use of the namespace, destructuring, aliasing, passing on, counts), a type-position import (`import('...').X`, `typeof import('...').fn`)
 *    and every use of `createRequire`. Oracle files are scanned for re-exports of a watched module (a re-export there would hand the old names on).
 * 2. What is counted. `getProvider` and `PROVIDERS` are allowed but COUNTED per file (RESIDUAL_OLD_IDENTITY_USES: since step 3.4 only the hosted tools of
 *    utils/mcpIntegration.ts, phases 5 and 6: the key variable names came from the registry's `envKey`, and config/index.ts has no use left);
 *    `getProviderMcpEndpoints` is KEPT (hosted tools). The table must be exactly equal to the measured numbers.
 * 3. Behaviour is not keyed on a provider's NAME. A comparison of a provider id with the id of a built-in provider (idLiterals.ts has the rule: `providerId === 'ollama'`,
 *    `config.get('provider') !== 'x'`, `case 'x':` over such an expression; not protocols, not kinds, not sub-command names) is counted per file (RESIDUAL_ID_LITERALS),
 *    and what is left is two files: config/index.ts (3: the address overrides of `ollama`, `custom` and `openai`, 3.6; the `z.ai` of the key variables went in
 *    3.4) and renderer/commands.ts (4: the model-list flows of `modelscope` and `custom`, 3.5). The ids come from the registry, not from a list written here.
 * 3a. (step 3.5a N10) Nor by a TABLE keyed by names: an object literal with two or more keys that are ids of built-in providers is counted per file (RESIDUAL_ID_TABLES; `buildIdentityLine`
 *    had one until 3.5a). Measured: one, `PROTOCOLS` in config/index.ts, a table of protocol names. NOT seen (written in idLiterals.ts): a Set, array or Map of ids (the order lists of the
 *    registry, three lists in utils/mcpIntegration.ts for the hosted tools of phases 5 and 6), a table built by code, computed keys.
 * 3b. (step 3.4, keysGuard.ts, its own file and test) Only config/index.ts, config/configStore.ts and utils/telegramCredentials.ts may import utils/keychain, and no
 *    production file names a key variable of the registry (`process.env.OPENAI_API_KEY`...): keys are asked for through the (provider, origin) resolver.
 * 4. `extractOpenAIUsage` is called with exactly ONE argument (scanSingleArgument): a second argument (the provider id) would run the oracle's `google` branch, and any
 *    other use of the name (`.map(extractOpenAIUsage)`, an alias passed on) hides the arguments. The rule for Google's thinking tokens is `completionWithGap` of
 *    src/utils/kindRules.ts, by kind.
 *
 * What it does NOT see (known, contrived, not closed): a function reached through a module that is neither watched nor an oracle file, an absolute-path or `file:` specifier,
 * `eval`, a file that is not .ts/.tsx (none exist under src/); an id carried under another name (`const p = config.get('provider'); p === 'ollama'`, `currentProvider`,
 * `String(providerId)`, `this.config.get('provider')`), a test through a list or a Set (`['ollama'].includes(id)`), a lookup table keyed by id built other than as an object literal (the display names of
 * `buildIdentityLine` were an object literal and are caught by 3a since 3.5a, when they went to `providerInfo(id)?.name`), a variable that holds the literal. What it DOES see besides `providerId`,
 * `provider` and `providerName`: a property named `id` (`provider.id === 'ollama'`). A production file may not import a `__fixtures__` directory (those files are never scanned).
 *
 * The oracle set is the code the golden test (src/providers/golden) uses as its independent witness until step 3.7: src/config/providers.ts and src/utils/tokenTracker.ts
 * themselves, the legacy templates and their generator, the golden test, scripts/** (outside src) and src/utils/catalogueExport.ts. Step 3.7 deletes them and this
 * guard with them.
 */
import ts from 'typescript';
import { scanIdLiterals, scanIdTables } from './idLiterals';
import type { IdLiteralHit, IdTableHit } from './idLiterals';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * The guard works in the REVERSE direction (step 3.3f, K10): it does not list what is forbidden, it lists what is ALLOWED. Every export of a watched module
 * that is not on its allowed list is forbidden by definition, including exports added later, so a function nobody thought of cannot become the way back to
 * the old tables. (Until 3.3e there were three lists of forbidden names, REWIRED_FUNCTIONS, MOVED_WITH_THE_SWITCH and REWIRED_TRACKER_FUNCTIONS; the names
 * on them are forbidden now because they are not on the lists below, and guard.test.ts keeps them as a historical corpus that must stay forbidden.)
 */

/**
 * What production may still take from src/config/providers.ts: the COUNTED name (`PROVIDERS`, RESIDUAL_OLD_IDENTITY_USES) and the one KEPT name. `getProvider` left this list in
 * step 3.4: its last two production uses (config/index.ts, the key variable names) went to the registry, so it is forbidden by definition now.
 */
export const ALLOWED_FROM_PROVIDERS: readonly string[] = ['PROVIDERS', 'getProviderMcpEndpoints'];

/**
 * What production may still take from src/utils/tokenTracker.ts, each name with the reason it is not old knowledge about a provider (measured from the
 * production code at step 3.3f; guard.test.ts fails when a name here is no longer exported by the module, or no production file uses it).
 */
export const ALLOWED_FROM_TRACKER: Readonly<Record<string, string>> = {
  recordTokenUsage: 'the record store: writes one record per model reply (usage, model, provider, reported cost)',
  getTokenRecords: 'the record store: reads the records of a session',
  getRecordCount: 'the record store: how many records there are',
  // (runWithTokenScope, createTokenScope and resetTokenTracking are also the record store but no production file takes them from this module: 3.3f measured it. A
  // production file that starts to must add the name here with its reason.)
  getLastUsage: 'the record store: the last record',
  formatTokenCount: 'a formatter of a count of tokens (no provider knowledge)',
  formatTokenThreshold: 'a formatter of a token threshold (no provider knowledge)',
  formatCacheReadRates: 'a formatter of a list of cache read rates (the rates themselves come from the registry)',
  extractAnthropicUsage: 'reads the Anthropic wire format of a reply (no provider knowledge)',
  extractResponsesUsage: 'reads the Responses wire format of a reply (no provider knowledge)',
  responsesReportedCost: 'reads the cost a Responses reply reports (the xAI ticks); a wire format',
  extractOpenAIUsage: 'reads the OpenAI wire format of a reply; allowed ONLY with one argument (the oracle\'s `providerId` branch for google is never reached: completionWithGap in utils/kindRules.ts decides by kind)',
  TokenUsage: 'a type: the shape of a usage record',
  LongPromptPrice: 'a type: the shape of a long-prompt price tier, named by the /cost screen helpers (the numbers come from the registry)',
};

/**
 * A module the guard watches. With `allowed`, every name the module exports that is not in it is forbidden (the rule of step 3.3f); with `names` (only
 * the tests of the scanner's mechanisms use it) exactly those names are forbidden.
 */
export interface WatchedModule {
  /** Path from the repo root, without extension. */
  module: string;
  allowed?: readonly string[];
  names?: readonly string[];
}

export const WATCHED: readonly WatchedModule[] = [
  { module: 'src/config/providers', allowed: ALLOWED_FROM_PROVIDERS },
  { module: 'src/utils/tokenTracker', allowed: Object.keys(ALLOWED_FROM_TRACKER) },
];

/** The names of a watched module that production must not use, as a predicate (`has` = forbidden). */
export function forbiddenOf(w: WatchedModule): { has(name: string): boolean } {
  if (w.allowed !== undefined) {
    const allowed = new Set(w.allowed);
    return { has: (name) => !allowed.has(name) };
  }
  const names = new Set(w.names ?? []);
  return { has: (name) => names.has(name) };
}

/**
 * The two names of the old catalogue that production code still uses after 3.3e, for what is NOT the identity, the wire or the address of a
 * provider: the keys' variable names (3.4), the hosted tools (phases 5 and 6). Not forbidden: counted per file (RESIDUAL_OLD_IDENTITY_USES).
 */
/**
 * (`getProvider` is still COUNTED here although it is no longer allowed since step 3.4: a use of it is a violation, and counting it too keeps the table honest
 * about an attempt to bring it back.)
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
 * without the table being updated. (Step 3.4 took the row of src/config/index.ts out: its two uses read the old catalogue for the key variable names, which the
 * resolver now takes from the registry.)
 */
export const RESIDUAL_OLD_IDENTITY_USES: Readonly<Record<string, ResidualUse>> = {
  'src/utils/mcpIntegration.ts': {
    uses: 4,
    reason: 'the hosted tools of Z.AI and MiniMax (MCP endpoints, base URL of the openai protocol): phases 5 and 6, SCHEMA 17',
  },
};

/**
 * What the templates do not carry and the final guard keeps allowing on purpose: the hosted tools (Z.AI MCP
 * endpoints) belong to phases 5 and 6 (SCHEMA 17), and `groupLabel` has no field. `PROVIDERS` is a constant and is not named
 * here, but the 4 uses of it in utils/mcpIntegration.ts are KEPT for the same reason: they stay as a row of
 * RESIDUAL_OLD_IDENTITY_USES, so a 3.3e author who deletes that table because "everything moved" must keep that row.
 */
export const KEPT_ON_THE_OLD_MODULE: readonly string[] = ['getProviderMcpEndpoints'];

/** Every old name production code may still use today (the residual identity names are counted, the others are not looked at). */
export const DEFERRED_TO_LATER_STEPS: readonly string[] = [...RESIDUAL_OLD_IDENTITY_NAMES.filter((name) => ALLOWED_FROM_PROVIDERS.includes(name)), ...KEPT_ON_THE_OLD_MODULE];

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
  if (/(^|\/)__fixtures__(\/|$)/.test(base)) return true; // fixtures are for tests; a production file importing one would bring unscanned code in (review E-2)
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
  const namespaces = new Map<string, { has(name: string): boolean }>();
  const flag = (name: string, how: string) => out.push({ file: fileRel, name, how });
  const moduleOf = (specifier: string): { has(name: string): boolean } | null => {
    const found = watchedModuleFor(repoRoot, fileRel, specifier, watched);
    // every import form passes through here with its specifier, so this is also where a production file importing an oracle or
    // harness file is seen (the old MODULES are guarded by name below; these files are guarded by being off limits)
    const target = targetOf(repoRoot, fileRel, specifier);
    if (target !== null && importsOracleOrHarness(target)) flag('*', `imports ${target}, an oracle or harness file`);
    return found ? forbiddenOf(found) : null;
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
        const names = namespaces.get(node.text) as { has(name: string): boolean };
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
    const names = forbiddenOf(found);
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
 * The names a file takes from the watched modules, whatever they are (an import of any form counts, a namespace member counts by its name). Found by running the
 * scanner with an EMPTY allowed list, so that every name is a "violation"; the guard uses it to say which allowed names production really uses.
 */
export function namesTaken(repoRoot: string, fileRel: string, text: string, modules: readonly string[]): { module: string; name: string }[] {
  const out: { module: string; name: string }[] = [];
  for (const module of modules) {
    for (const v of scanSource(repoRoot, fileRel, text, [{ module, allowed: [] }])) if (v.name !== '*') out.push({ module, name: v.name });
  }
  return out;
}

/** The names a module exports, read from its source with the TypeScript parser (functions, classes, constants, types, interfaces, enums, `export { a as b }`). */
export function exportsOfModule(text: string, fileName = 'module.ts'): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names: string[] = [];
  const exported = (node: ts.Node): boolean => (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
  for (const node of source.statements) {
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) && node.name && exported(node)) {
      names.push(node.name.text);
    } else if (ts.isVariableStatement(node) && exported(node)) {
      for (const d of node.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.push(d.name.text);
        else for (const el of d.name.elements) if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) names.push(el.name.text);
      }
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) names.push(el.name.text);
    }
  }
  return [...new Set(names)];
}

/**
 * What is wrong with the allowed lists (empty when right): an allowed name that the module does not export (it went away, or was never there), and an allowed
 * name that no production file uses (the list may not excuse more than production needs). `taken` is what production takes, per module (`namesTaken`).
 */
export function allowedListProblems(
  watched: readonly WatchedModule[],
  exportsByModule: Readonly<Record<string, readonly string[]>>,
  taken: readonly { module: string; name: string }[],
): string[] {
  const out: string[] = [];
  for (const w of watched) {
    if (w.allowed === undefined) continue;
    const exports = new Set(exportsByModule[w.module] ?? []);
    const used = new Set(taken.filter((t) => t.module === w.module).map((t) => t.name));
    for (const name of w.allowed) {
      if (!exports.has(name)) out.push(`${w.module}: allowed name ${name} is not exported by the module`);
      else if (!used.has(name)) out.push(`${w.module}: allowed name ${name} is used by no production file (remove it from the list)`);
    }
    if (new Set(w.allowed).size !== w.allowed.length) out.push(`${w.module}: the allowed list names something twice`);
  }
  return out;
}

/**
 * Calls of `extractOpenAIUsage` that are not a plain call with exactly ONE argument (step 3.3f K4, K10 c): a second argument (the provider id: the oracle's google
 * branch would run), a spread, and every other use of the name (`.map(extractOpenAIUsage)`, an alias passed on, assigned or returned), because after that the
 * arguments are not visible. Follows a named import with or without an alias, a destructured dynamic import or require, and a namespace member.
 */
export function scanSingleArgument(repoRoot: string, fileRel: string, text: string, module = 'src/utils/tokenTracker', name = 'extractOpenAIUsage'): Violation[] {
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const watched: readonly WatchedModule[] = [{ module, names: [name] }];
  const locals = new Set<string>();
  const namespaces = new Set<string>();
  const out: Violation[] = [];
  const isModule = (specifier: string): boolean => watchedModuleFor(repoRoot, fileRel, specifier, watched) !== null;
  const flag = (how: string) => out.push({ file: fileRel, name, how });
  const collect = (node: ts.Node): void => {
    // `export { extractOpenAIUsage } from '<tracker>'` would hand the function to a file nobody watches (a facade): the one-argument rule could not follow it (review E-1)
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && isModule(node.moduleSpecifier.text) &&
        node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) if ((el.propertyName ?? el.name).text === name) flag(`${name} re-exported (a facade): the arguments of its calls would no longer be visible`);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && isModule(node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) if ((el.propertyName ?? el.name).text === name) locals.add(el.name.text);
      }
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) namespaces.add(clause.namedBindings.name.text);
      if (clause?.name) namespaces.add(clause.name.text);
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression) && isModule(node.moduleReference.expression.text)) {
      namespaces.add(node.name.text);
    }
    if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0]) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) && isModule(node.arguments[0].text)) {
      let holder: ts.Node = node.parent;
      if (ts.isAwaitExpression(holder) || ts.isParenthesizedExpression(holder)) holder = holder.parent;
      if (ts.isVariableDeclaration(holder) && ts.isObjectBindingPattern(holder.name)) {
        for (const el of holder.name.elements) {
          const imported = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name;
          if (ts.isIdentifier(imported) && imported.text === name && ts.isIdentifier(el.name)) locals.add(el.name.text);
        }
      } else if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
        namespaces.add(holder.name.text);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  const check = (reference: ts.Expression, what: string): void => {
    const parent = reference.parent;
    if (ts.isCallExpression(parent) && parent.expression === reference) {
      if (parent.arguments.length !== 1 || ts.isSpreadElement(parent.arguments[0])) flag(`${what} called with ${parent.arguments.length} argument(s) or a spread: ${name} takes ONE`);
    } else {
      flag(`${what} used other than as a call with one argument (passed on, aliased, mapped or returned)`);
    }
  };
  const visit = (node: ts.Node): void => {
    // `ReturnType<typeof extractOpenAIUsage>` names the type of the function, it calls and passes on nothing
    const inTypeQuery = (n: ts.Node): boolean => ts.isTypeQueryNode(n.parent) || (ts.isQualifiedName(n.parent) && ts.isTypeQueryNode(n.parent.parent));
    if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !inTypeQuery(node) && isReference(node)) {
      if (locals.has(node.text)) check(node, node.text);
      else if (namespaces.has(node.text)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (parent.name.text === name) check(parent, `${node.text}.${name}`);
        } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
          if (!ts.isStringLiteralLike(parent.argumentExpression)) flag(`${node.text}[...] with a computed key`);
          else if (parent.argumentExpression.text === name) check(parent, `${node.text}['${name}']`);
        } else {
          flag(`the namespace ${node.text} used as a value (destructured, aliased or passed on)`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  if (locals.size > 0 || namespaces.size > 0) visit(source);
  return out;
}

export interface IdLiteralUse {
  /** How many comparisons of a provider id with the id of a built-in provider the file still has (see idLiterals.ts for the rule). */
  uses: number;
  /** What each is for and which step removes it. */
  reason: string;
}

/**
 * The table of step 3.3f (K10 b): the id-literal comparisons that production code still has, per file, with the reason. The test compares it with what the rule
 * measures (idLiteralMismatches): EXACTLY equal, so a count can neither grow, nor appear in a file that is not listed, nor stay excused after the use is gone.
 * The seven other files that had them at 8c56370 (api/index.ts 7, main.ts 2, agent.ts 1, agentChat.ts 4, agentStream.ts 1) are at 0 and have no row.
 */
export const RESIDUAL_ID_LITERALS: Readonly<Record<string, IdLiteralUse>> = {
  'src/config/index.ts': {
    uses: 3,
    reason: 'the three address overrides in resolveBaseUrl: `ollama` (ollamaUrl), `custom` (customBaseUrl), `openai` (OPENAI_BASE_URL); settings of the client tied to an id (migration: step 3.6). The `z.ai` of the key variables (envApiKey) went in step 3.4: the names are the registry\'s `envKey`',
  },
  'src/renderer/commands.ts': {
    uses: 4,
    reason: 'the model-list flows of `modelscope` and `custom` in /provider and /model: `hasOwnFlow` (2 comparisons), the modelscope flow, the custom flow (step 3.5: `models.endpoint` of the provider file)',
  },
};

/** What differs between the id-literal counts measured in the tree and the table (empty when exactly equal). Pure, so the test can attack it with made-up numbers. */
export function idLiteralMismatches(measured: Readonly<Record<string, number>>, table: Readonly<Record<string, IdLiteralUse>> = RESIDUAL_ID_LITERALS): string[] {
  const out: string[] = [];
  for (const [file, uses] of Object.entries(measured)) {
    if (!Object.prototype.hasOwnProperty.call(table, file)) out.push(`${file}: ${uses} comparison(s) of a provider id with a built-in id and no entry in the table`);
    else if (uses > table[file].uses) out.push(`${file}: ${uses} comparison(s), the table excuses ${table[file].uses}`);
    else if (uses < table[file].uses) out.push(`${file}: ${uses} comparison(s), the table still excuses ${table[file].uses} (update the table)`);
  }
  for (const file of Object.keys(table)) {
    if (!Object.prototype.hasOwnProperty.call(measured, file)) out.push(`${file}: no comparison left, the table still excuses ${table[file].uses} (remove the entry)`);
    if (table[file].reason.trim() === '' || table[file].uses < 1) out.push(`${file}: an entry needs at least one comparison and a reason`);
  }
  return out;
}

export interface IdTableUse {
  /** How many object literals with two or more keys that are built-in provider ids the file has. */
  tables: number;
  reason: string;
}

/**
 * The table of step 3.5a (N10): object literals keyed by provider ids (idLiterals.ts `scanIdTables`), per file, with the reason. Measured on the tree at 3.5a: one, and it is not a table of
 * providers (see the reason). `buildIdentityLine`'s `known` table, which the comparison rule could not see, went in 3.5a.
 */
export const RESIDUAL_ID_TABLES: Readonly<Record<string, IdTableUse>> = {
  'src/config/index.ts': {
    tables: 1,
    reason: '`PROTOCOLS`, the display names of the two STORED PROTOCOLS (`openai`, `anthropic`), which are also ids of two built-in providers; a table of protocols, not of providers',
  },
};

/** What differs between the id-table counts measured in the tree and the table (empty when exactly equal). Pure, so the test can attack it with made-up numbers. */
export function idTableMismatches(measured: Readonly<Record<string, number>>, table: Readonly<Record<string, IdTableUse>> = RESIDUAL_ID_TABLES): string[] {
  const out: string[] = [];
  for (const [file, tables] of Object.entries(measured)) {
    if (!Object.prototype.hasOwnProperty.call(table, file)) out.push(`${file}: ${tables} object literal(s) keyed by built-in provider ids and no entry in the table`);
    else if (tables > table[file].tables) out.push(`${file}: ${tables} table(s), the table excuses ${table[file].tables}`);
    else if (tables < table[file].tables) out.push(`${file}: ${tables} table(s), the table still excuses ${table[file].tables} (update the table)`);
  }
  for (const file of Object.keys(table)) {
    if (!Object.prototype.hasOwnProperty.call(measured, file)) out.push(`${file}: no table left, the table still excuses ${table[file].tables} (remove the entry)`);
    if (table[file].reason.trim() === '' || table[file].tables < 1) out.push(`${file}: an entry needs at least one table and a reason`);
  }
  return out;
}

export interface TreeScan {
  scanned: string[];
  violations: Violation[];
  residual: Record<string, number>;
  /** Id-literal comparisons per file (only when `ids` was given), and the hits behind them. */
  idLiterals: Record<string, number>;
  idHits: IdLiteralHit[];
  /** Object literals keyed by two or more built-in ids per file (step 3.5a N10), and the hits behind them. */
  idTables: Record<string, number>;
  idTableHits: IdTableHit[];
  /** What each production file takes from the watched modules. */
  taken: { file: string; module: string; name: string }[];
}

/**
 * Every production file under `<repoRoot>/src` with the violations of those outside the oracle set and the harness, how often each of them still uses the
 * residual names of the old catalogue (only files that do), the id-literal comparisons (when `ids`, the ids of the built-in providers, is given), the calls of
 * `extractOpenAIUsage` that do not have exactly one argument (counted as violations), and the names taken from the watched modules.
 */
export function scanTree(repoRoot: string, watched: readonly WatchedModule[] = WATCHED, ids?: ReadonlySet<string>): TreeScan {
  const scanned: string[] = [];
  const violations: Violation[] = [];
  const residual: Record<string, number> = {};
  const idLiterals: Record<string, number> = {};
  const idHits: IdLiteralHit[] = [];
  const idTables: Record<string, number> = {};
  const idTableHits: IdTableHit[] = [];
  const taken: { file: string; module: string; name: string }[] = [];
  const modules = watched.map((w) => w.module);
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
      violations.push(...scanSingleArgument(repoRoot, rel, text));
      for (const t of namesTaken(repoRoot, rel, text, modules)) taken.push({ file: rel, ...t });
      const uses = countResidualUses(repoRoot, rel, text);
      if (uses > 0) residual[rel] = uses;
      if (ids) {
        const hits = scanIdLiterals(rel, text, ids);
        if (hits.length > 0) { idLiterals[rel] = hits.length; idHits.push(...hits); }
        const tables = scanIdTables(rel, text, ids);
        if (tables.length > 0) { idTables[rel] = tables.length; idTableHits.push(...tables); }
      }
    }
  };
  walk(join(repoRoot, 'src'));
  return { scanned, violations, residual, idLiterals, idHits, idTables, idTableHits, taken };
}
