/**
 * Step 3.5c2 O7 (critic F7): the guard is INVERTED. It reads EVERY production file under src/ (not the tests, not the wiring harness in src/providers/wiring/)
 * with the TypeScript parser and finds every direct network call: every reference to the global `fetch`, called or not (an alias, a default parameter, `?? fetch`,
 * `(0, fetch)()`, `fetch.call`; review A-1), any use of `globalThis.fetch` or `globalThis['fetch']` (`global`, `window`, `self` too), a call of `<anything>.request(`
 * and `http.get(` / `https.get(`. Each one must be on the list below, by FILE and LINE TEXT, with its reason; the count per entry is exact. Separately, only the two
 * node:http transports may import the node:http client family (http, https, http2, undici), whatever the binding; .mts and .cts files are read too.
 * Allowed are only: the helper every provider request goes through (config/sameOriginFetch.ts), the two node:http transports of Ollama (R2, R3/R7: they follow
 * no redirect and refuse every 3xx; that rule is pinned by the loopback tests of api/redirectSites.test.ts, not here), and the senders that do not go to a
 * provider. A new call anywhere else, also a second one in a listed file, fails here; so does an entry that no longer matches anything.
 * (By line TEXT, not line number: a number moves with every edit above it, the text of the call does not.)
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

interface SenderHit { readonly file: string; readonly line: number; readonly kind: string; readonly text: string }

/** Every direct network call in `text` (see the header). Comments and strings are not code, so they hold none. */
function scanSenders(file: string, text: string): SenderHit[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lines = text.split('\n');
  const hits: SenderHit[] = [];
  const hit = (node: ts.Node, kind: string): void => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    hits.push({ file, line: line + 1, kind, text: lines[line].trim() });
  };
  const globals = ['globalThis', 'global', 'window', 'self'];
  const visit = (node: ts.Node): void => {
    // every reference to the global fetch, called or not; not the name after a dot, not a property or member name, not `typeof fetch` in a type. It replaces a
    // rule for calls only, so a call is still ONE hit on the same line (review A-1)
    if (ts.isIdentifier(node) && node.text === 'fetch') {
      const p = node.parent;
      const named = ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) ||
        ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)) && p.name === node) ||
        (ts.isQualifiedName(p) && p.right === node);
      if (!named && !(ts.isBindingElement(p) && p.propertyName === node) && !ts.isTypeQueryNode(p)) hit(node, 'fetch(');
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && globals.includes(node.expression.text) &&
      ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'fetch') {
      hit(node, 'globalThis.fetch');
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'request') hit(node, '.request(');
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'get' && ts.isIdentifier(callee.expression) && (callee.expression.text === 'http' || callee.expression.text === 'https')) hit(node, 'http.get(');
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'fetch' && ts.isIdentifier(node.expression) && globals.includes(node.expression.text)) {
      hit(node, 'globalThis.fetch');
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/**
 * The production files: every .ts/.tsx/.mts/.cts under src/ that is not a test and not in the wiring harness (production never imports the harness:
 * src/providers/wiring/guard.ts importsOracleOrHarness fails if it does).
 */
function productionFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(ROOT, path).split('\\').join('/');
      if (entry.isDirectory()) {
        if (rel === 'src/providers/wiring') continue;
        walk(path);
      } else if (/\.[cm]?tsx?$/.test(entry.name) && !/\.test\.[cm]?tsx?$/.test(entry.name)) {
        out.push(rel);
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out.sort();
}

/** The node:http client family: a module that sends HTTP without fetch. */
const HTTP_CLIENT_MODULE = /^(node:)?(http|https|http2)$|^undici$/;

/** Every module of the node:http client family that `text` imports (import, export from, import = require, require(), import()), whatever the binding. */
function httpImports(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) &&
      HTTP_CLIENT_MODULE.test(node.moduleSpecifier.text)) found.push(node.moduleSpecifier.text);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression) &&
      HTTP_CLIENT_MODULE.test(node.moduleReference.expression.text)) found.push(node.moduleReference.expression.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg) && HTTP_CLIENT_MODULE.test(arg.text)) found.push(arg.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** The only production files that may import the node:http client family: the two Ollama transports (R2, R3/R7), which refuse every 3xx (O4). */
const HTTP_IMPORTERS: Readonly<Record<string, readonly string[]>> = {
  'src/api/index.ts': ['node:http', 'node:https'],
  'src/api/ollamaNative.ts': ['http', 'https'],
};

interface Allowed { readonly file: string; readonly text: string; readonly count: number; readonly reason: string }

const CLOUD = 'Codeep cloud (codeep.dev): sign-in, devices, sessions, tasks; not a provider';
/** The only direct network calls allowed in production, each with its reason. */
const ALLOWED_SENDERS: readonly Allowed[] = [
  { file: 'src/config/sameOriginFetch.ts', text: 'const send: SameOriginFetchImpl = fetchImpl ?? ((target, request) => globalThis.fetch(target, request));', count: 1, reason: 'THE helper of every provider request (O1)' },
  { file: 'src/api/index.ts', text: 'const req = lib.request({', count: 1, reason: 'R2: chat for kind ollama over node:http; every 3xx is a RedirectRefusedError (O4)' },
  { file: 'src/api/ollamaNative.ts', text: 'req = lib.request({', count: 1, reason: 'R3/R7: /api/chat of the native Ollama API over node:http; every 3xx is a RedirectRefusedError (O4)' },
  { file: 'src/renderer/commands.ts', text: "const res = await fetch('https://codeep.dev/api/tasks', {", count: 2, reason: 'tasks on codeep.dev; not a provider' },
  { file: 'src/utils/codeepCloud.ts', text: 'const res = await fetch(`${API_BASE}/api/auth/cli`, {', count: 1, reason: CLOUD },
  { file: 'src/utils/codeepCloud.ts', text: 'const res = await fetch(`${API_BASE}/api/auth/cli?code=${code}`);', count: 1, reason: CLOUD },
  { file: 'src/utils/codeepCloud.ts', text: 'await fetch(`${API_BASE}/api/auth/cli/device`, {', count: 1, reason: CLOUD },
  { file: 'src/utils/codeepCloud.ts', text: 'void fetch(`${API_BASE}/api/auth/cli/device`, {', count: 1, reason: CLOUD },
  { file: 'src/utils/codeepCloud.ts', text: 'const res = await fetch(url.toString(), {', count: 3, reason: CLOUD },
  { file: 'src/utils/codeepCloud.ts', text: 'const res = await fetch(`${API_BASE}/api/tasks`, {', count: 1, reason: CLOUD },
  { file: 'src/utils/codeepCloud.ts', text: 'const res = await fetch(url, options);', count: 1, reason: `${CLOUD} (fetchWithRetry)` },
  { file: 'src/utils/skillBundlesCloud.ts', text: 'const res = await fetch(`${API_BASE}/api/skills`, {', count: 1, reason: 'skill bundles on codeep.dev; not a provider' },
  { file: 'src/utils/skillBundlesCloud.ts', text: 'const res = await fetch(url, { headers });', count: 1, reason: 'skill bundles on codeep.dev; not a provider' },
  { file: 'src/utils/skillBundlesCloud.ts', text: 'const res = await fetch(u.toString(), { headers });', count: 1, reason: 'skill bundles on codeep.dev; not a provider' },
  { file: 'src/utils/skillBundlesCloud.ts', text: 'const res = await fetch(`${API_BASE}/api/skills/${encodeURIComponent(idOrPath)}`, {', count: 1, reason: 'skill bundles on codeep.dev; not a provider' },
  { file: 'src/utils/update.ts', text: "const response = await fetch('https://registry.npmjs.org/codeep/latest', {", count: 1, reason: 'the npm registry (update check); not a provider' },
  { file: 'src/utils/telegramNotify.ts', text: 'const response = await fetch(`${API}${credentials.botToken}/sendMessage`, {', count: 1, reason: 'Telegram; not a provider' },
  { file: 'src/utils/telegramUpdates.ts', text: 'const response = await fetch(`${API}/bot${this.botToken}/getUpdates`, {', count: 1, reason: 'Telegram; not a provider' },
  { file: 'src/utils/telegramApproval.ts', text: 'const response = await fetch(`${API}/bot${this.credentials.botToken}/${method}`, {', count: 1, reason: 'Telegram; not a provider' },
  { file: 'src/utils/mcpStreamableHttp.ts', text: 'const res = await fetch(this.opts.url, {', count: 2, reason: "the user's own MCP server (streamable HTTP); not a provider" },
  { file: 'src/utils/mcpClient.ts', text: "await this.request('initialize', {", count: 2, reason: "a JSON-RPC method of the user's MCP server (not an HTTP request)" },
  { file: 'src/utils/mcpClient.ts', text: "const result = await this.request('tools/list', {}) as { tools?: McpTool[] };", count: 1, reason: 'a JSON-RPC method of the user\'s MCP server' },
  { file: 'src/utils/mcpClient.ts', text: "const result = await this.request('resources/list', {}) as { resources?: McpResource[] };", count: 1, reason: 'a JSON-RPC method of the user\'s MCP server' },
  { file: 'src/utils/mcpClient.ts', text: "const result = await this.request('resources/read', { uri }) as { contents?: McpResourceContent[] };", count: 1, reason: 'a JSON-RPC method of the user\'s MCP server' },
  { file: 'src/utils/mcpClient.ts', text: "const result = await this.request('prompts/list', {}) as { prompts?: McpPrompt[] };", count: 1, reason: 'a JSON-RPC method of the user\'s MCP server' },
  { file: 'src/utils/mcpClient.ts', text: "const result = await this.request('prompts/get', { name, arguments: args }) as { description?: string; messages?: McpPromptMessage[] };", count: 1, reason: 'a JSON-RPC method of the user\'s MCP server' },
  { file: 'src/utils/mcpClient.ts', text: "const result = await this.request('tools/call', { name, arguments: args }, opts) as", count: 1, reason: 'a JSON-RPC method of the user\'s MCP server' },
  { file: 'src/utils/webFetch.ts', text: 'const fetchImpl = opts.fetchImpl ?? globalThis.fetch;', count: 1, reason: 'fetch_url / @web: its own manual redirect loop with the SSRF guard (guardedFetch)' },
  { file: 'src/utils/retry.ts', text: 'return fetch(url, {', count: 1, reason: 'fetchWithTimeout, used by Codeep cloud only' },
];

/** What is found and not allowed, and what is allowed and not found (exact counts per entry). */
function senderMismatches(hits: readonly SenderHit[], allowed: readonly Allowed[]): { unexpected: string[]; stale: string[] } {
  const counts = new Map<string, number>();
  for (const h of hits) {
    const key = `${h.file} | ${h.text}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const unexpected: string[] = [];
  const stale: string[] = [];
  const expected = new Map<string, number>(allowed.map((a) => [`${a.file} | ${a.text}`, a.count]));
  for (const [key, n] of counts) {
    const want = expected.get(key) ?? 0;
    if (n > want) unexpected.push(`${key} (${n} found, ${want} allowed)`);
  }
  for (const [key, want] of expected) {
    const n = counts.get(key) ?? 0;
    if (n < want) stale.push(`${key} (${want} allowed, ${n} found)`);
  }
  return { unexpected, stale };
}

describe('the scanner sees every direct network call (tested on text first, so that a blind scanner cannot pass a clean tree)', () => {
  const kinds = (text: string) => scanSenders('src/x.ts', text).map((h) => h.kind);
  it('fetch(, globalThis.fetch (also global/window/self), <x>.request(, http.get( / https.get(', () => {
    expect(kinds('const r = await fetch(url, { method: "POST" });')).toEqual(['fetch(']);
    expect(kinds('const f = globalThis.fetch; f(url);')).toEqual(['globalThis.fetch']);
    expect(kinds('await globalThis.fetch(url);')).toEqual(['globalThis.fetch']);
    expect(kinds('global.fetch(url); window.fetch(url); self.fetch(url);')).toEqual(['globalThis.fetch', 'globalThis.fetch', 'globalThis.fetch']);
    expect(kinds("import https from 'https'; const req = https.request({ hostname: 'h' }, () => {});")).toEqual(['.request(']);
    expect(kinds("http.get('http://h/', () => {}); https.get('https://h/', () => {});")).toEqual(['http.get(', 'http.get(']);
  });
  it('not a call of those: comments, strings, other names', () => {
    expect(kinds('// await fetch(url)\n/* globalThis.fetch(url) */\nconst s = "fetch(url)";')).toEqual([]);
    expect(kinds('await sameOriginFetch(url, init); await fetchImpl(url); await doFetch(url); obj.get(url); map.get(k);')).toEqual([]);
  });
  it('a new call in a file that is not listed, or a second one in a listed file, is reported; a listed call that is gone is reported', () => {
    const newFile = scanSenders('src/utils/newProvider.ts', 'export const go = () => fetch("https://api.example.test/v1/chat/completions", { method: "POST" });');
    expect(senderMismatches(newFile, ALLOWED_SENDERS).unexpected).toEqual(['src/utils/newProvider.ts | export const go = () => fetch("https://api.example.test/v1/chat/completions", { method: "POST" }); (1 found, 0 allowed)']);
    const twice = scanSenders('src/utils/update.ts', "const response = await fetch('https://registry.npmjs.org/codeep/latest', {\n});\nconst response = await fetch('https://registry.npmjs.org/codeep/latest', {\n});");
    expect(senderMismatches(twice, ALLOWED_SENDERS.filter((a) => a.file === 'src/utils/update.ts')).unexpected).toHaveLength(1);
    expect(senderMismatches([], ALLOWED_SENDERS.filter((a) => a.file === 'src/utils/update.ts')).stale).toHaveLength(1);
  });
  it("fetch as a value, aliased or called another way, and globalThis['fetch'] (review A-1); a property, a member or a type named fetch is not one", () => {
    expect(kinds('const f = fetch; f(u);')).toEqual(['fetch(']);
    expect(kinds('function go(u: string, fetchImpl: typeof fetch = fetch) { return fetchImpl(u); }')).toEqual(['fetch(']);
    expect(kinds('(o.f ?? fetch)(u); (0, fetch)(u); fetch.call(undefined, u); Reflect.apply(fetch, undefined, [u]);')).toEqual(['fetch(', 'fetch(', 'fetch(', 'fetch(']);
    expect(kinds("globalThis['fetch'](u); window['fetch'](u);")).toEqual(['globalThis.fetch', 'globalThis.fetch']);
    expect(kinds('const o = { fetch: 1 }; o.fetch(u); let t: typeof fetch; interface I { fetch(): void } const { fetch: g } = o;')).toEqual([]);
    expect(kinds('let v: typeof globalThis.fetch; class C { fetch = 1; get fetch2() { return 1; } fetch3() {} }')).toEqual([]);
  });
  it('every import of node:http, https, http2 or undici, whatever the binding (review A-1); net, fs and a string are not one', () => {
    expect(httpImports('src/x.ts', "import { request } from 'node:https'; import * as h from 'node:http'; import { get } from 'https'; import h2 from 'http2'; const u = require('undici'); const m = await import('node:http');"))
      .toEqual(['node:https', 'node:http', 'https', 'http2', 'undici', 'node:http']);
    expect(httpImports('src/x.ts', "export { request } from 'http'; import h = require('node:https');")).toEqual(['http', 'node:https']);
    expect(httpImports('src/x.ts', "import { isIP } from 'net'; import fs from 'node:fs'; const s = 'node:http';")).toEqual([]);
  });
});

describe('the real tree', () => {
  it('every direct network call of production is on the list, and every entry of the list is found (exact counts)', () => {
    const hits = productionFiles().flatMap((file) => scanSenders(file, readFileSync(join(ROOT, file), 'utf8')));
    expect(hits.length).toBeGreaterThan(20);
    expect(senderMismatches(hits, ALLOWED_SENDERS)).toEqual({ unexpected: [], stale: [] });
  });

  it('only the two node:http transports import the node:http client family', () => {
    const found: Record<string, string[]> = {};
    for (const file of productionFiles()) {
      const modules = httpImports(file, readFileSync(join(ROOT, file), 'utf8'));
      if (modules.length > 0) found[file] = modules;
    }
    expect(found).toEqual(HTTP_IMPORTERS);
  });

  it('no provider request is sent outside the helper: the files of R1-R13 hold no direct call but the node:http transports', () => {
    for (const file of ['src/utils/agentChat.ts', 'src/utils/taskPlanner.ts', 'src/utils/mcpIntegration.ts', 'src/config/index.ts', 'src/config/modelList.ts', 'src/renderer/commands/modelListRequest.ts']) {
      expect(scanSenders(file, readFileSync(join(ROOT, file), 'utf8')), file).toEqual([]);
    }
    expect(scanSenders('src/api/index.ts', readFileSync(join(ROOT, 'src/api/index.ts'), 'utf8')).map((h) => h.text)).toEqual(['const req = lib.request({']);
    expect(scanSenders('src/api/ollamaNative.ts', readFileSync(join(ROOT, 'src/api/ollamaNative.ts'), 'utf8')).map((h) => h.text)).toEqual(['req = lib.request({']);
  });
});
