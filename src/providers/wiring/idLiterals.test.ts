/**
 * The id-literal rule (idLiterals.ts, step 3.3f K10 b), attacked in BOTH directions on COPIES of source text: what it must catch, and the three kinds of look-alikes
 * a plain text search finds (protocol comparisons, kind comparisons, names of sub-commands) that it must not.
 */
import { describe, expect, it, vi } from 'vitest';
import { scanIdLiterals, scanIdTables } from './idLiterals';

// This file reads the whole source tree: about 3 s on a quiet machine against the 5 s default, so a busy one (a simulator, a CI runner) timed it out (step 3.5b1 review).
vi.setConfig({ testTimeout: 30_000 });

const IDS: ReadonlySet<string> = new Set(['openrouter', 'ollama', 'google', 'anthropic', 'openai', 'custom', 'modelscope', 'z.ai', 'deepseek']);
const hits = (text: string): string[] => scanIdLiterals('src/example.ts', text, IDS).map((h) => h.id);

describe('what the rule catches', () => {
  it.each([
    ["if (providerId === 'openrouter') {}", ['openrouter']],
    ["if (providerId !== 'ollama') {}", ['ollama']],
    ["if (providerId == 'google') {}", ['google']],
    ["if (providerId != 'google') {}", ['google']],
    ["if ('openrouter' === providerId) {}", ['openrouter']],
    ["if ('ollama' !== providerId) {}", ['ollama']],
    ["if (target.providerId === 'anthropic') {}", ['anthropic']],
    ["if (a.b.c.providerId === 'anthropic') {}", ['anthropic']],
    ["if (resolution.provider === 'custom') {}", ['custom']],
    ["if (x?.providerName === 'deepseek') {}", ['deepseek']],
    ["if (target['providerId'] === 'z.ai') {}", ['z.ai']],
    ["if (config.get('provider') !== 'ollama') {}", ['ollama']],
    ["if (config.get('provider') === 'openai') {}", ['openai']],
    ["if ('ollama' === config.get('provider')) {}", ['ollama']],
    ["if ((providerId as string) === 'openrouter') {}", ['openrouter']],
    ["if (providerId! === 'openrouter') {}", ['openrouter']],
    ["if ((config.get('provider') as string) === 'ollama') {}", ['ollama']],
    ["const x = providerId === 'google' ? 1 : 2;", ['google']],
    ["return providerId === 'openrouter' && typeof data?.usage?.cost === 'number';", ['openrouter']],
    ["switch (providerId) { case 'openrouter': a(); break; case 'ollama': b(); break; default: c(); }", ['openrouter', 'ollama']],
    ["switch (config.get('provider')) { case 'custom': break; }", ['custom']],
    ["switch (target.providerId) { case 'modelscope': break; }", ['modelscope']],
    ["if (providerId === 'openrouter' || providerId === 'ollama') {}", ['openrouter', 'ollama']],
    ["const hasOwnFlow = identity?.dynamicModels && (identity.kind === 'openrouter' || providerId === 'modelscope' || providerId === 'custom');", ['modelscope', 'custom']],
    ['if (providerId === `ollama`) {}', ['ollama']],
    // the `id` of an object the registry hands out (review E-4)
    ["if (provider.id === 'ollama') {}", ['ollama']],
    ["if (info?.id === 'openrouter') {}", ['openrouter']],
    ["if (resolution.provider.id !== 'google') {}", ['google']],
    ["if ('custom' === entry.id) {}", ['custom']],
    ["switch (provider.id) { case 'modelscope': break; }", ['modelscope']],
  ])('%s', (text, expected) => {
    expect(hits(text)).toEqual(expected);
  });
});

describe('what the rule leaves alone (the look-alikes of a text search)', () => {
  it.each([
    // protocols
    ["if (protocol === 'anthropic') {}", 'a protocol'],
    ["if (stored === 'openai') {}", 'a stored protocol'],
    ["if (target.protocol !== 'anthropic') {}", 'a protocol property'],
    ["const wire = protocol === 'anthropic' ? 'anthropic' : 'openai';", 'protocol twice'],
    ["if (config.get('protocol') === 'anthropic') {}", 'config.get of the protocol'],
    // kinds
    ["if (identity.kind === 'openrouter') {}", 'a kind'],
    ["if (providerInfo(p)?.kind === 'ollama') {}", 'a kind through a call'],
    ["if (resolution.provider.kind === 'google') {}", 'a kind below a provider'],
    ["if (kind !== 'openrouter') {}", 'a kind variable'],
    // a bare `id` is far too common to count; `.kind` and `.protocol` of the same objects are not carriers
    ["if (id === 'ollama') {}", 'a bare identifier id'],
    ["if (info?.kind === 'ollama') {}", 'the kind of an object that also has an id'],
    ["if (entry.protocol === 'anthropic') {}", 'the protocol of an object that also has an id'],
    // sub-command names
    ["switch (sub) { case 'openrouter': break; case 'ollama': break; }", 'switch over a sub-command'],
    ["switch (command) { case 'custom': break; }", 'switch over a command'],
    ["switch (args[0]) { case 'openrouter': break; }", 'switch over an argument'],
    // other values and other sides
    ["if (providerId === 'not-a-builtin') {}", 'a string that is no built-in id'],
    ["if (providerId === someOtherId) {}", 'two identifiers'],
    ["if (providerId === getId()) {}", 'a call on the other side'],
    ["if (providerIdOf(x) === 'openrouter') {}", 'a call named like a carrier is no carrier'],
    ["if (getProvider() === 'ollama') {}", 'a call is no carrier'],
    ["if (providerId.startsWith('ollama')) {}", 'a method call is not a comparison'],
    ["if (providerId > 'ollama') {}", 'not an equality operator'],
    ["if (providerIds.includes('ollama')) {}", 'a list, not a carrier'],
    ["if (config.get('model') === 'openai') {}", 'config.get of another key'],
    ["if (settings.get('provider') === 'ollama') {}", 'a get on an object that is not config'],
    ["if (id === 'ollama') {}", 'an identifier that is not a carrier name'],
    ["const text = \"providerId === 'ollama'\"; // providerId === 'ollama'", 'inside a string and a comment'],
    ["if (x.provider.name === 'openrouter') {}", 'the carrier is not the last name'],
    ["if (providers[0] === 'ollama') {}", 'an element access with a number'],
    ["if (target[key] === 'ollama') {}", 'an element access with a computed key'],
  ])('%s  (%s)', (text) => {
    expect(hits(text)).toEqual([]);
  });

  it('a switch whose cases are no ids is left alone even over a carrier', () => {
    expect(hits("switch (providerId) { case 'something-else': break; default: break; }")).toEqual([]);
  });
});

describe('what the rule reports', () => {
  it('the line, the id and the comparison as written', () => {
    const out = scanIdLiterals('src/x.ts', "const a = 1;\n\nif (providerId === 'ollama') {\n}", IDS);
    expect(out).toEqual([{ file: 'src/x.ts', line: 3, id: 'ollama', text: "providerId === 'ollama'" }]);
  });

  it('every built-in id counts: the ids are an input, not a list in the rule', () => {
    for (const id of IDS) expect(hits(`if (providerId === '${id}') {}`), id).toEqual([id]);
    expect(scanIdLiterals('src/x.ts', "if (providerId === 'ollama') {}", new Set(['google']))).toEqual([]);
  });

  it('tsx files are parsed as tsx', () => {
    expect(scanIdLiterals('src/x.tsx', "const a = <div>{providerId === 'ollama' ? 1 : 2}</div>;", IDS).map((h) => h.id)).toEqual(['ollama']);
  });
});

// ---------------------------------------------------------------- the table rule (step 3.5a N10)

const tables = (text: string): string[][] => scanIdTables('src/example.ts', text, IDS).map((h) => h.ids);

describe('scanIdTables: an object literal keyed by two or more built-in ids is a table of providers', () => {
  it.each([
    // the table buildIdentityLine had until 3.5a, in its own shape
    ["const known: Record<string, string> = { 'z.ai': 'Z.AI', openai: 'OpenAI', anthropic: 'Anthropic', deepseek: 'DeepSeek', ollama: 'Ollama (local)' };", [['z.ai', 'openai', 'anthropic', 'deepseek', 'ollama']]],
    ["const a = { openai: 1, anthropic: 2 };", [['openai', 'anthropic']]],
    ["const a = { 'openai': 1, 'google': 2 };", [['openai', 'google']]],
    ["const a = { openai, google };", [['openai', 'google']]],
    ["const a = { openai: 1, other: 2, google: 3 };", [['openai', 'google']]],
    ["const a = { [`x`]: 1, openai: 1, google: 3 };", [['openai', 'google']]],
    ["const a = { ...rest, openai: 1, google: 3 };", [['openai', 'google']]],
    ["f({ openai: 1, google: 3 });", [['openai', 'google']]],
    ["export default { custom: 1, modelscope: 2 };", [['custom', 'modelscope']]],
    ["const a = { x: { openai: 1, google: 2 }, y: { ollama: 1, custom: 2 } };", [['openai', 'google'], ['ollama', 'custom']]],
    ["const a = { openai: 1, openai: 2, google: 3 };", [['openai', 'google']]],
  ])('%s', (text, expected) => {
    expect(tables(text)).toEqual(expected);
  });

  it.each([
    ['one id is not a table', "const a = { openai: 1, other: 2 };"],
    ['the same id twice is one id', "const a = { openai: 1, openai: 2 };"],
    ['keys that are not ids', "const a = { foo: 1, bar: 2, baz: 3 };"],
    ['a computed key is not seen', "const a = { ['openai']: 1, [x]: 2 };"],
    ['values that are ids are not keys', "const a = { first: 'openai', second: 'google' };"],
    ['an array of ids is not an object literal (named in the header as not seen)', "const a = ['openai', 'google', 'anthropic'];"],
    ['a type literal is no value', "type T = { openai: string; google: string };"],
    ['an interface is no value', "interface I { openai: string; google: string }"],
    ['a destructuring pattern is no table', "const { openai, google } = x;"],
    ['a Map built from pairs is not seen', "const m = new Map([['openai', 1], ['google', 2]]);"],
    ['a table built by code is not seen', "const t: Record<string, number> = {}; t['openai'] = 1; t['google'] = 2;"],
    ['the keys of ANOTHER set of names', "const a = { generic: 1, openrouter2: 2 };"],
  ])('%s: not a hit', (_label, text) => {
    expect(tables(text)).toEqual([]);
  });

  it('reports the file, the line and the literal as written', () => {
    const found = scanIdTables('src/a.ts', "const x = 1;\nconst t = {\n  openai: 1,\n  google: 2,\n};\n", IDS);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'src/a.ts', line: 2, ids: ['openai', 'google'] });
    expect(found[0].text).toBe('{ openai: 1, google: 2, }');
  });
});
