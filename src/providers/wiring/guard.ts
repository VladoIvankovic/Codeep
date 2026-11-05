/**
 * The guard of step 3.3a (A5): no production file outside the oracle set may use the old functions that the callers were
 * rewired away from. It reads the files with the TypeScript parser. It first finds the imports of the OLD MODULE
 * (src/config/providers, any relative spelling) and then looks at the NAMES taken from it: `import { a as b }`,
 * `import x = require()`, a re-export (`export { a } from`, `export * from`, `export * as ns from`), a dynamic `import()`
 * or `require()` (a computed specifier cannot be followed and counts), and a namespace (`import * as p`, `const p = await
 * import()`): `p.name` and `p['name']` are checked by name and ANY other use of the namespace (destructuring it, passing it
 * on, aliasing it, `Object.values(p)`) counts, because after that the names are no longer visible. Oracle files are
 * scanned for re-exports of the old module too (a re-export there would let a caller reach an old function through a file
 * that is not the old module). What it does NOT see: a function reached through a module that is not the old one and is
 * not an oracle file. A caller that keeps importing a function this step did not rewire (the wire and address
 * functions of 3.3c, the knowledge functions of 3.3b) is not a violation.
 *
 * The oracle set is the code the golden test (src/providers/golden) uses as its independent witness until step 3.7:
 * src/config/providers.ts and src/utils/tokenTracker.ts themselves, the legacy templates and their generator, the golden
 * test, scripts/** (outside src) and src/utils/catalogueExport.ts.
 */
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** The functions of src/config/providers.ts that A2 and A3 replaced by src/providers (see the report's table). */
export const REWIRED_FUNCTIONS: readonly string[] = [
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
];

/**
 * Still used by production code on purpose: they are rewired in 3.3b (knowledge about a model) and 3.3c (wire and meta),
 * and 3.3c ends with a guard for ALL old functions. Listed so nobody mistakes them for forgotten.
 */
export const DEFERRED_TO_LATER_STEPS: readonly string[] = [
  'supportsNativeTools', 'providerNoStreamWithTools', 'chatCompletionsCannotCallTools', 'toolsForceReasoningOff', 'openAIWireApi',
  'openAIWireSetting', 'responsesDialectFor', 'getProviderBaseUrl', 'getProviderAuthHeader', 'getProviderMcpEndpoints',
  'getProvider', 'getProviderList', 'getProviderModels', 'isNoApiKeyProvider', 'isDynamicModelsProvider', 'isFlatFeeProvider',
  'replacementModelFor', 'agentTurnReasoningNote', 'agentToolsNote',
];

export interface Violation {
  file: string;
  name: string;
  how: string;
}

const OLD_MODULE = 'src/config/providers';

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

export function isProductionFile(relPath: string): boolean {
  return /\.tsx?$/.test(relPath) && !/\.test\.tsx?$/.test(relPath) && !/\.d\.ts$/.test(relPath) && !relPath.includes('/__fixtures__/');
}

function pointsAtOldModule(repoRoot: string, fileRel: string, specifier: string): boolean {
  if (!specifier.startsWith('.')) return false;
  const target = relative(repoRoot, resolve(dirname(join(repoRoot, fileRel)), specifier)).split('\\').join('/');
  return target === OLD_MODULE || target === `${OLD_MODULE}.js` || target === `${OLD_MODULE}.ts` || target === `${OLD_MODULE}/index`;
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

/** The violations in one file's text. `fileRel` is relative to the repo root; `names` are the functions to look for. */
export function scanSource(repoRoot: string, fileRel: string, text: string, names: readonly string[] = REWIRED_FUNCTIONS): Violation[] {
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Violation[] = [];
  const watched = new Set(names);
  const namespaces = new Set<string>();
  const flag = (name: string, how: string) => out.push({ file: fileRel, name, how });

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && pointsAtOldModule(repoRoot, fileRel, node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const imported = (el.propertyName ?? el.name).text;
          if (watched.has(imported)) flag(imported, el.propertyName ? `import { ${imported} as ${el.name.text} }` : `import { ${imported} }`);
        }
      }
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) namespaces.add(clause.namedBindings.name.text);
      if (clause?.name) namespaces.add(clause.name.text);
    }
    // `import p = require('...')`: does not compile under module ESNext, but nothing else would catch it if it did
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteralLike(node.moduleReference.expression) && pointsAtOldModule(repoRoot, fileRel, node.moduleReference.expression.text)) {
      namespaces.add(node.name.text);
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && pointsAtOldModule(repoRoot, fileRel, node.moduleSpecifier.text)) {
      if (!node.exportClause) flag('*', 'export * from the old module');
      else if (ts.isNamespaceExport(node.exportClause)) flag('*', `export * as ${node.exportClause.name.text} from the old module`);
      else if (ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          const exported = (el.propertyName ?? el.name).text;
          if (watched.has(exported)) flag(exported, `export { ${exported} } from`);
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
      if ((isDynamicImport || isRequire) && pointsAtOldModule(repoRoot, fileRel, node.arguments[0].text)) {
        const what = isDynamicImport ? 'dynamic import' : 'require call';
        // `const { a, b } = await import(...)` names what is taken; `const ns = await import(...)` is a namespace; anything
        // else cannot be analysed and counts as a violation.
        let holder: ts.Node = node.parent;
        if (ts.isAwaitExpression(holder) || ts.isParenthesizedExpression(holder)) holder = holder.parent;
        if (ts.isVariableDeclaration(holder) && ts.isObjectBindingPattern(holder.name)) {
          for (const el of holder.name.elements) {
            const imported = (el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName : el.name);
            if (ts.isIdentifier(imported) && watched.has(imported.text)) flag(imported.text, `const { ${imported.text} } = ${what}`);
          }
        } else if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
          namespaces.add(holder.name.text);
        } else {
          flag('*', `${what} of the old module whose use cannot be followed`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (namespaces.size > 0) {
    const uses = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && namespaces.has(node.text) && isReference(node)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          if (watched.has(parent.name.text)) flag(parent.name.text, `${node.text}.${parent.name.text}`);
        } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
          if (!ts.isStringLiteralLike(parent.argumentExpression)) flag('*', `${node.text}[...] with a computed key`);
          else if (watched.has(parent.argumentExpression.text)) flag(parent.argumentExpression.text, `${node.text}['${parent.argumentExpression.text}']`);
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
 * Re-exports of the old module in one file (used on the ORACLE files, which `scanSource` is not run on): a re-export there
 * would let a caller reach an old function through a file that is not the old module.
 */
export function scanReexports(repoRoot: string, fileRel: string, text: string, names: readonly string[] = REWIRED_FUNCTIONS): Violation[] {
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Violation[] = [];
  const watched = new Set(names);
  for (const node of source.statements) {
    if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier) ||
        !pointsAtOldModule(repoRoot, fileRel, node.moduleSpecifier.text)) continue;
    if (!node.exportClause) out.push({ file: fileRel, name: '*', how: 're-exports everything of the old module' });
    else if (ts.isNamespaceExport(node.exportClause)) out.push({ file: fileRel, name: '*', how: `export * as ${node.exportClause.name.text} of the old module` });
    else for (const el of node.exportClause.elements) {
      const exported = (el.propertyName ?? el.name).text;
      if (watched.has(exported)) out.push({ file: fileRel, name: exported, how: `re-exports ${exported}` });
    }
  }
  return out;
}

/** Every production file under `<repoRoot>/src` with the violations of those outside the oracle set. */
export function scanTree(repoRoot: string, names: readonly string[] = REWIRED_FUNCTIONS): { scanned: string[]; violations: Violation[] } {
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
      if (isOracle(rel)) {
        violations.push(...scanReexports(repoRoot, rel, readFileSync(full, 'utf8'), names));
        continue;
      }
      scanned.push(rel);
      violations.push(...scanSource(repoRoot, rel, readFileSync(full, 'utf8'), names));
    }
  };
  walk(join(repoRoot, 'src'));
  return { scanned, violations };
}
