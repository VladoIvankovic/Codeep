/**
 * The two rules step 3.4 adds to the guard (guard.ts closes step 3.3; this file is its sibling for keys), both read from the production code with the
 * TypeScript parser, in the same way (every .ts file under src/ that is not an oracle file, not the harness, and not a test):
 *
 * 1. WHO MAY OPEN THE KEY STORE. `src/utils/keychain.ts` (the keychain and the plaintext fallback, addressed by an opaque name) is imported by exactly the files in
 *    ALLOWED_KEYCHAIN_IMPORTERS: config/index.ts (the key store of providers), config/configStore.ts (named by the spec of 3.4 as a permitted importer; it
 *    imports nothing from the keychain today and the rule does not require it to) and utils/telegramCredentials.ts (Telegram's token, the account `telegram`: not a
 *    provider). Any other production import (static, dynamic `import()`, `require`, a re-export) is a violation: a key read from that store by a provider id
 *    alone, around the (provider, origin) resolver, would be one. (Only this module is watched; see "What it does NOT see".)
 * 2. WHO MAY READ A KEY VARIABLE. The environment variables that supply a provider's key are the `envKey` names of the registry (`ZAI_API_KEY`, `OPENAI_API_KEY`...).
 *    Production code may not name one in `process.env.NAME`, `process.env['NAME']` or `const { NAME } = process.env`: the one place that reads them is the
 *    resolver (config/keyStore.ts), which gets the names from the registry and reads them only for an approved triple (SCHEMA 16.3), and src/api and
 *    config/index.ts hand it `process.env` without naming a variable. A name read anywhere else would be a key sent to an address nobody approved.
 *    (The receiver may be wrapped in parentheses, `as`, `<T>`, `!` or `satisfies`; the wrappers are removed before it is tested.)
 *
 * What it does NOT see (known; the review of 3.4 probed each of these on a copy of the tree and none exists in the code today). THIS GUARD IS A TRIPWIRE, NOT A PROOF
 * that no key is read by a provider id alone; the behaviour is closed by the resolver's tests, the corpus and the review.
 *   Rule 2: an environment object copied or imported before it is read (`const e = process.env; e.OPENAI_API_KEY`, `import { env } from 'node:process'`,
 *   `globalThis.process.env.X`, `process['env'].X`, a parameter that defaults to `process.env`), a computed name (`process.env[name]`), a name assembled from parts,
 *   a spread or `Object.entries(process.env)`, a helper that takes the name as an argument, `eval`. It DOES see the plain forms and the same forms wrapped in
 *   parentheses, `as`, `<T>`, `!` or `satisfies` (`(process.env as any).X`, `process.env!.X`): those wrappers are removed before the receiver is tested.
 *   Rule 1: it concerns `src/utils/keychain` ONLY. Not seen: a direct import of the `@napi-rs/keyring` package (the only production importer today is utils/keychain.ts
 *   itself), a plaintext key read through the configuration (`config.get('apiKeys' | 'providerApiKeys' | 'apiKey')` from any production file), `createRequire(...)(path)`
 *   or `const r = require; r(path)`, and every file that is not .ts. Production code that sits in a `__fixtures__` directory or in a `*.test.ts` file is outside the
 *   scan by the older rule of guard.ts.
 */
import ts from 'typescript';
import { dirname, join, relative, resolve } from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { isHarness, isOracle, isProductionFile } from './guard';
import type { Violation } from './guard';

export const ALLOWED_KEYCHAIN_IMPORTERS: readonly string[] = [
  'src/config/index.ts',
  'src/config/configStore.ts',
  'src/utils/telegramCredentials.ts',
];

/** The files that may name a key variable of the registry: none. (The list exists so that a test can show the rule bites an addition.) */
export const KEY_VARIABLE_READERS: readonly string[] = [];

const KEYCHAIN_MODULE = 'src/utils/keychain';

const resolveTarget = (repoRoot: string, fileRel: string, specifier: string): string | null =>
  specifier.startsWith('.') ? relative(repoRoot, resolve(dirname(join(repoRoot, fileRel)), specifier)).split('\\').join('/') : null;

const isKeychain = (target: string | null): boolean =>
  target !== null && (target === KEYCHAIN_MODULE || target === `${KEYCHAIN_MODULE}.js` || target === `${KEYCHAIN_MODULE}.ts` || target === `${KEYCHAIN_MODULE}/index`);

/** Rule 1: the ways a file can reach utils/keychain (import, export-from, import(), require, import = require, import type) when it is not an allowed importer. */
export function scanKeychainImports(repoRoot: string, fileRel: string, text: string, allowed: readonly string[] = ALLOWED_KEYCHAIN_IMPORTERS): Violation[] {
  if (allowed.includes(fileRel)) return [];
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Violation[] = [];
  const hit = (how: string): void => { out.push({ file: fileRel, name: KEYCHAIN_MODULE, how }); };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      if (isKeychain(resolveTarget(repoRoot, fileRel, node.moduleSpecifier.text))) hit(ts.isImportDeclaration(node) ? 'import' : 'export from');
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression)) {
      if (isKeychain(resolveTarget(repoRoot, fileRel, node.moduleReference.expression.text))) hit('import = require');
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      if ((isImport || isRequire) && node.arguments.length > 0) {
        const arg = node.arguments[0];
        if (ts.isStringLiteralLike(arg)) {
          if (isKeychain(resolveTarget(repoRoot, fileRel, arg.text))) hit(isImport ? 'dynamic import' : 'require');
        } else {
          out.push({ file: fileRel, name: KEYCHAIN_MODULE, how: `${isImport ? 'import' : 'require'} with a computed specifier (cannot be followed)` });
        }
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      if (isKeychain(resolveTarget(repoRoot, fileRel, node.argument.literal.text))) hit('type import');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** The expression inside parentheses, `as`, `<T>`, `!` and `satisfies` wrappers (they change the type, not the value, so `(process.env as any).X` is `process.env.X`). */
const unwrap = (node: ts.Node): ts.Node => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
};

const isProcessEnv = (node: ts.Node): boolean => {
  const env = unwrap(node);
  if (!ts.isPropertyAccessExpression(env) || env.name.text !== 'env') return false;
  const owner = unwrap(env.expression);
  return ts.isIdentifier(owner) && owner.text === 'process';
};

/** Rule 2: `process.env.NAME`, `process.env['NAME']`, `const { NAME } = process.env` for a NAME that is in `names` (the registry's `envKey` names). */
export function scanKeyVariableReads(fileRel: string, text: string, names: ReadonlySet<string>, allowed: readonly string[] = KEY_VARIABLE_READERS): Violation[] {
  if (allowed.includes(fileRel)) return [];
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Violation[] = [];
  const hit = (name: string, how: string): void => { out.push({ file: fileRel, name, how }); };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression) && names.has(node.name.text)) hit(node.name.text, 'process.env.NAME');
    else if (ts.isElementAccessExpression(node) && isProcessEnv(node.expression) && ts.isStringLiteralLike(node.argumentExpression) && names.has(node.argumentExpression.text)) hit(node.argumentExpression.text, "process.env['NAME']");
    else if (ts.isVariableDeclaration(node) && node.initializer && isProcessEnv(node.initializer) && ts.isObjectBindingPattern(node.name)) {
      for (const element of node.name.elements) {
        const key = element.propertyName ?? element.name;
        if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && names.has(key.text)) hit(key.text, 'const { NAME } = process.env');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

export interface KeysTreeScan {
  scanned: string[];
  keychainImports: Violation[];
  variableReads: Violation[];
}

/** Both rules over every production file under `<repoRoot>/src`. `names` is the set of key variable names (from the registry). */
export function scanKeysTree(repoRoot: string, names: ReadonlySet<string>): KeysTreeScan {
  const scanned: string[] = [];
  const keychainImports: Violation[] = [];
  const variableReads: Violation[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== 'node_modules') walk(full);
        continue;
      }
      const rel = relative(repoRoot, full).split('\\').join('/');
      if (!isProductionFile(rel) || isOracle(rel) || isHarness(rel)) continue;
      scanned.push(rel);
      const text = readFileSync(full, 'utf8');
      keychainImports.push(...scanKeychainImports(repoRoot, rel, text));
      variableReads.push(...scanKeyVariableReads(rel, text, names));
    }
  };
  walk(join(repoRoot, 'src'));
  return { scanned, keychainImports, variableReads };
}
