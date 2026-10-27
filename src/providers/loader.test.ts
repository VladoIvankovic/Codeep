import { afterAll, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import {
  MAX_FILE_BYTES,
  PROVIDERS_FILE_NAME,
  SUPPORTED_SCHEMA_VERSION,
  enabledProviders,
  findProvider,
  loadProvidersFile,
  parse,
  providersFilePath,
  validateDocument,
} from './index';
import { jsonErrorOffset } from './util';

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');
const zaiText = fixture('zai.json');
const claudeText = fixture('claude.json');

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-providers-test-'));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const minimal = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example' }] }], ...extra });

describe('where the file lives (SCHEMA 1)', () => {
  it('$CODEEP_CONFIG_DIR/providers.json when set', () => {
    expect(providersFilePath({ CODEEP_CONFIG_DIR: '/tmp/cfg' }, '/home/u')).toBe(join('/tmp/cfg', 'providers.json'));
  });
  it('else <home>/.codeep/providers.json', () => {
    expect(providersFilePath({}, '/home/u')).toBe(join('/home/u', '.codeep', 'providers.json'));
    expect(providersFilePath({ CODEEP_CONFIG_DIR: '' }, '/home/u')).toBe(join('/home/u', '.codeep', 'providers.json'));
    expect(providersFilePath({ CODEEP_CONFIG_DIR: undefined }, '/home/u')).toBe(join('/home/u', '.codeep', 'providers.json'));
  });
  it('reads the environment it is given, not process.env', () => {
    const before = process.env.CODEEP_CONFIG_DIR;
    expect(providersFilePath({ CODEEP_CONFIG_DIR: '/elsewhere' }, '/h')).toBe(join('/elsewhere', PROVIDERS_FILE_NAME));
    expect(process.env.CODEEP_CONFIG_DIR).toBe(before);
  });
});

describe('18: File | invalid JSON, root not an object, bad schemaVersion, providers not an array -> no providers; message', () => {
  const failing: Array<[string, string, string]> = [
    ['empty text', '', 'invalid-json'],
    ['only whitespace', '  \n ', 'invalid-json'],
    ['truncated', '{"schemaVersion": 1, "providers": [', 'invalid-json'],
    ['trailing comma', '{"schemaVersion": 1, "providers": [],}', 'invalid-json'],
    ['comments', '{"schemaVersion": 1, // no\n "providers": []}', 'invalid-json'],
    ['single quotes', "{'schemaVersion': 1}", 'invalid-json'],
    ['two documents', '{"schemaVersion":1,"providers":[]}{}', 'invalid-json'],
    ['NaN', '{"schemaVersion": NaN}', 'invalid-json'],
    ['null root', 'null', 'invalid-root'],
    ['array root', '[]', 'invalid-root'],
    ['number root', '5', 'invalid-root'],
    ['string root', '"x"', 'invalid-root'],
    ['missing schemaVersion', '{"providers": []}', 'invalid-schema-version'],
    ['schemaVersion a string', '{"schemaVersion": "1", "providers": []}', 'invalid-schema-version'],
    ['schemaVersion 0', '{"schemaVersion": 0, "providers": []}', 'invalid-schema-version'],
    ['schemaVersion negative', '{"schemaVersion": -1, "providers": []}', 'invalid-schema-version'],
    ['schemaVersion 1.5', '{"schemaVersion": 1.5, "providers": []}', 'invalid-schema-version'],
    ['schemaVersion null', '{"schemaVersion": null, "providers": []}', 'invalid-schema-version'],
    ['schemaVersion true', '{"schemaVersion": true, "providers": []}', 'invalid-schema-version'],
    ['missing providers', '{"schemaVersion": 1}', 'invalid-providers'],
    ['providers an object', '{"schemaVersion": 1, "providers": {}}', 'invalid-providers'],
    ['providers null', '{"schemaVersion": 1, "providers": null}', 'invalid-providers'],
    ['providers a string', '{"schemaVersion": 1, "providers": "x"}', 'invalid-providers'],
  ];
  it.each(failing)('%s', (_label, text, code) => {
    const r = parse(text);
    expect(r.fileValid).toBe(false);
    expect(r.providers).toEqual([]);
    expect(r.readOnly).toBe(false);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({ level: 'error', code, path: '' });
    expect(r.diagnostics[0]!.message).toContain('no providers loaded');
  });

  it('a file with "providers": [] is a deliberate empty setup, not an error', () => {
    const r = parse('{"schemaVersion": 1, "providers": []}');
    expect(r).toMatchObject({ fileValid: true, providers: [], diagnostics: [], readOnly: false, schemaVersion: 1 });
  });

  it('more than 100 providers: the file is rejected (the limit belongs to the file)', () => {
    const many = (n: number) => JSON.stringify({ schemaVersion: 1, providers: new Array(n).fill(0).map((_, i) => ({ id: `p${i}`, name: 'P', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example' }] })) });
    const ok = parse(many(100));
    expect(ok.providers).toHaveLength(100);
    expect(ok.providers.every((p) => !p.disabled)).toBe(true);
    const over = parse(many(101));
    expect(over.fileValid).toBe(false);
    expect(over.diagnostics[0]!.code).toBe('too-many-providers');
  });

  it('a leading byte order mark is ignored (RFC 8259 allows parsers to do so)', () => {
    const r = parse('\ufeff' + minimal());
    expect(r.fileValid).toBe(true);
    expect(r.providers).toHaveLength(1);
  });

  it('a file over 1 MiB is refused before parsing; exactly 1 MiB is read', () => {
    const base = minimal();
    const exact = base + ' '.repeat(MAX_FILE_BYTES - Buffer.byteLength(base));
    expect(Buffer.byteLength(exact)).toBe(MAX_FILE_BYTES);
    expect(parse(exact).fileValid).toBe(true);
    const over = parse(exact + ' ');
    expect(over.fileValid).toBe(false);
    expect(over.diagnostics[0]!.code).toBe('file-too-large');
    // the limit counts bytes, not characters
    const multibyte = '"' + 'ä'.repeat(MAX_FILE_BYTES / 2) + '"';
    expect(parse(multibyte).diagnostics[0]!.code).toBe('file-too-large');
  });

  it('parse never throws, whatever it is given', () => {
    for (const value of [undefined, null, 5, {}, [], Symbol.iterator.toString()]) {
      expect(() => parse(value as unknown as string)).not.toThrow();
    }
    expect(parse(undefined as unknown as string).fileValid).toBe(false);
  });

  it('deeply nested JSON does not overflow anything', () => {
    const deep = '['.repeat(100_000) + ']'.repeat(100_000);
    expect(() => parse(deep)).not.toThrow();
    const nestedBody = `{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"request":{"body":{"deep":${deep}}}}]}`;
    const r = parse(nestedBody);
    expect(r.providers[0]!.disabled).toBeNull();
  });
});

describe('1 (SCHEMA 1, Duplicate keys): in one JSON object the last of two equal keys wins, and nothing is reported', () => {
  const base = '"name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}]';

  it('{"id":"a","id":"b"} is a provider with the id b', () => {
    const r = parse(`{"schemaVersion":1,"providers":[{"id":"a","id":"b",${base}}]}`);
    expect(r.diagnostics).toEqual([]);
    expect(r.providers[0]!.id).toBe('b');
    expect(r.providers[0]!.config!.id).toBe('b');
    expect((r.providers[0]!.raw as any).id).toBe('b'); // the earlier value is gone from what a rewrite would write
    expect(r.providers[0]!.disabled).toBeNull();
  });

  it('it is the last one even when the last is the invalid one, and the first valid one does not rescue it', () => {
    const r = parse(`{"schemaVersion":1,"providers":[{"id":"good","id":"BAD ID",${base}}]}`);
    expect(r.providers[0]!.disabled).not.toBeNull();
    expect(r.providers[0]!.id).toBeNull();
    const reverse = parse(`{"schemaVersion":1,"providers":[{"id":"BAD ID","id":"good",${base}}]}`);
    expect(reverse.providers[0]!.disabled).toBeNull();
    expect(reverse.providers[0]!.id).toBe('good');
    expect(reverse.diagnostics).toEqual([]);
  });

  it('at the root, in a protocol, in headers and in a model entry', () => {
    const r = parse(
      '{"schemaVersion":2,"schemaVersion":1,"providers":[{"id":"x","name":"X","name":"Y",' +
        '"protocols":[{"protocol":"anthropic","protocol":"openai-chat","baseUrl":"https://a.example","baseUrl":"https://b.example/v1","headers":{"X-Title":"first","X-Title":"second"}}],' +
        '"models":{"list":[{"id":"m","contextWindow":1,"contextWindow":2}]}}]}',
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.readOnly).toBe(false);
    expect(r.schemaVersion).toBe(1);
    const c = r.providers[0]!.config!;
    expect(c.name).toBe('Y');
    expect(c.protocols).toEqual([{ protocol: 'openai-chat', baseUrl: 'https://b.example/v1', headers: { 'X-Title': 'second' } }]);
    expect(c.models.list[0]!.contextWindow).toBe(2);
  });

  it('two providers keys: the last providers array is the file', () => {
    const r = parse(`{"schemaVersion":1,"providers":[{"id":"first",${base}}],"providers":[{"id":"second",${base}}]}`);
    expect(r.providers.map((p) => p.id)).toEqual(['second']);
  });
});

describe('12 (SCHEMA 18): the limits - at the limit everything loads, one over is refused', () => {
  const entry = { protocol: 'openai-chat', baseUrl: 'https://x.example' };
  const provider = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'x', name: 'X', protocols: [entry], ...extra });
  const file = (...providers: unknown[]): string => JSON.stringify({ schemaVersion: 1, providers });
  /** n protocol entries: the four known protocols first, then well-formed names this loader does not know (skipped with a warning). */
  const protocols = (n: number): unknown[] =>
    Array.from({ length: n }, (_, i) => (i < 4 ? { protocol: ['openai-chat', 'openai-responses', 'anthropic', 'gemini'][i], baseUrl: `https://p${i}.example` } : { protocol: `future-${i}`, baseUrl: 'https://f.example' }));
  const ok = { id: 'ok', name: 'OK', protocols: [entry] };

  it('9 protocols disable the provider; 8 do not; the other providers load either way', () => {
    const eight = parse(file(provider({ protocols: protocols(8) }), ok));
    expect(eight.providers[0]!.disabled).toBeNull();
    expect(eight.providers[0]!.config!.protocols).toHaveLength(4);
    expect(eight.diagnostics.every((d) => d.code === 'unknown-protocol')).toBe(true);
    const nine = parse(file(provider({ protocols: protocols(9) }), ok));
    expect(nine.providers[0]!.disabled).toMatchObject({ code: 'invalid-field' });
    expect(nine.providers[0]!.config).toBeNull();
    expect(nine.providers[1]!.disabled).toBeNull();
    expect(nine.diagnostics).toHaveLength(1);
    expect(nine.diagnostics[0]).toMatchObject({ level: 'error', path: '/providers/0/protocols', code: 'invalid-field' });
    expect(nine.diagnostics[0]!.message).toContain('8');
    expect((nine.providers[0]!.raw as any).protocols).toHaveLength(9); // kept byte for byte
  });

  it('1001 models disable the provider; 1000 do not', () => {
    const models = (n: number) => ({ list: Array.from({ length: n }, (_, i) => ({ id: `m${i}` })) });
    const exact = parse(file(provider({ models: models(1000) }), ok));
    expect(exact.diagnostics).toEqual([]);
    expect(exact.providers[0]!.config!.models.list).toHaveLength(1000);
    const over = parse(file(provider({ models: models(1001) }), ok));
    expect(over.providers[0]!.disabled).toMatchObject({ code: 'invalid-field' });
    expect(over.providers[1]!.disabled).toBeNull();
    expect(over.diagnostics[0]).toMatchObject({ level: 'error', path: '/providers/0/models/list' });
    expect(over.diagnostics[0]!.message).toContain('1000');
  });

  it('201 families disable the provider; 200 do not', () => {
    const families = (n: number) => Array.from({ length: n }, (_, i) => ({ match: `f${i}`, contextWindow: 1 + i }));
    const exact = parse(file(provider({ families: families(200) }), ok));
    expect(exact.diagnostics).toEqual([]);
    expect(exact.providers[0]!.config!.families).toHaveLength(200);
    const over = parse(file(provider({ families: families(201) }), ok));
    expect(over.providers[0]!.disabled).toMatchObject({ code: 'invalid-field' });
    expect(over.providers[1]!.disabled).toBeNull();
    expect(over.diagnostics[0]).toMatchObject({ level: 'error', path: '/providers/0/families' });
    expect(over.diagnostics[0]!.message).toContain('200');
  });

  const many = (n: number): string => file(...Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: 'P', protocols: [entry] })));

  it('101 providers reject the whole file, through parse and through loadProvidersFile; 100 load', () => {
    const dir = tempDir();
    for (const [n, loads] of [[100, true], [101, false]] as const) {
      const text = many(n);
      const parsed = parse(text);
      expect(parsed.fileValid, `parse ${n}`).toBe(loads);
      expect(parsed.providers, `parse ${n}`).toHaveLength(loads ? n : 0);
      const path = join(dir, `providers-${n}.json`);
      writeFileSync(path, text);
      const disk = loadProvidersFile(path);
      expect(disk.status).toBe('loaded');
      const result = disk.status === 'loaded' ? disk.result : null;
      expect(result!.fileValid, `file ${n}`).toBe(loads);
      expect(result!.providers, `file ${n}`).toHaveLength(loads ? n : 0);
      if (!loads) {
        expect(result!.diagnostics).toEqual([{ level: 'error', path: '', code: 'too-many-providers', message: expect.stringContaining('100') }]);
        expect(result!.root).not.toBeNull(); // the parsed root is returned, so a caller can see what the file held
      }
    }
  });

  it('a file of 1 MiB loads and one byte more is refused, through parse and through loadProvidersFile', () => {
    const dir = tempDir();
    const text = minimal();
    expect(MAX_FILE_BYTES).toBe(1_048_576); // written out: the other tests build their files from the constant
    const exact = text + ' '.repeat(1_048_576 - Buffer.byteLength(text));
    expect(Buffer.byteLength(exact)).toBe(1_048_576);
    const path = join(dir, 'exact.json');
    writeFileSync(path, exact);
    const a = loadProvidersFile(path);
    expect(a.status === 'loaded' && a.result.fileValid).toBe(true);
    expect(parse(exact).fileValid).toBe(true);
    writeFileSync(path, exact + ' ');
    const b = loadProvidersFile(path);
    expect(b.status).toBe('unreadable');
    expect(b.status === 'unreadable' && b.diagnostics[0]).toMatchObject({ level: 'error', code: 'file-too-large' });
    expect(parse(exact + ' ')).toMatchObject({ fileValid: false, providers: [] });
  });

  it('validateDocument agrees: at the limit valid, one over invalid (providers, protocols, models, families)', () => {
    const doc = (extra: Record<string, unknown>) => ({ schemaVersion: 1, providers: [provider(extra)] });
    const known = (n: number) => Array.from({ length: n }, (_, i) => ({ protocol: 'openai-chat', baseUrl: `https://p${i}.example` }));
    const list = (n: number) => ({ list: Array.from({ length: n }, (_, i) => ({ id: `m${i}` })) });
    const fams = (n: number) => Array.from({ length: n }, (_, i) => ({ match: `f${i}` }));
    expect(validateDocument(doc({ protocols: known(8) })).valid).toBe(true);
    expect(validateDocument(doc({ protocols: known(9) })).valid).toBe(false);
    expect(validateDocument(doc({ models: list(1000) })).valid).toBe(true);
    expect(validateDocument(doc({ models: list(1001) })).valid).toBe(false);
    expect(validateDocument(doc({ families: fams(200) })).valid).toBe(true);
    expect(validateDocument(doc({ families: fams(201) })).valid).toBe(false);
    expect(validateDocument(JSON.parse(many(100))).valid).toBe(true);
    const over = validateDocument(JSON.parse(many(101)));
    expect(over.valid).toBe(false);
    expect(over.errors.map((e) => e.code)).toEqual(['too-many-providers']);
  });
});

describe('where JSON went wrong is reported without quoting the file', () => {
  it.each([
    ['{', 1, 2],
    ['{"a":}', 1, 6],
    ['{"a": 1,}', 1, 9],
    ['[1,2', 1, 5],
    ['[1,]', 1, 4],
    ['{\n  "a": 1,\n  "b": ,\n}', 3, 8],
    ['// x', 1, 1],
    ["{'a':1}", 1, 2],
    ['01', 1, 2],
    ['{"a":1}{"b":2}', 1, 8],
    ['{"a":"x\ny"}', 1, 8],
    ['{"a":"\\q"}', 1, 7],
    ['{"a":tru}', 1, 6],
    ['{"a":-}', 1, 6],
    ['\n\n  x', 3, 3],
    // Review B30: a Windows file. CR is whitespace to the scanner (RFC 8259); only LF starts a line.
    ['{\r\n  "a": 1,\r\n}', 3, 1],
    ['{\r\n  "a": ,\r\n}', 2, 8],
  ])('%j is reported at line %d, column %d', (text, line, column) => {
    const r = parse(text);
    expect(r.diagnostics[0]!.message).toBe(`invalid JSON at line ${line}, column ${column}; no providers loaded`);
  });

  it('a key that sits before the syntax error is never in the message', () => {
    const SECRET = 'sk-ant-SENTINEL-abcdef0123456789';
    for (const text of [
      `{"schemaVersion": 1, "providers": [{"apiKey": "${SECRET}", oops}]}`,
      `{"schemaVersion": 1, "apiKey": ${SECRET}}`,
      `{"token": "${SECRET}",}`,
      `${SECRET}`,
    ]) {
      const r = parse(text);
      expect(r.fileValid).toBe(false);
      expect(JSON.stringify(r)).not.toContain(SECRET);
      expect(JSON.stringify(r)).not.toContain(SECRET.slice(0, 12));
    }
  });

  it('the scanner agrees with JSON.parse on valid documents', () => {
    for (const text of [zaiText, claudeText, '[]', '{}', '[[],{}]', '{"a":[1,-2.5e+3,true,false,null,"x\\u00e4\\n"]}', ' \n[ 1 , 2 ]\t', '"s"', '0', '-0.5', '1E5']) {
      expect(jsonErrorOffset(text), text.slice(0, 30)).toBeNull();
    }
  });

  it('the scanner agrees with JSON.parse on thousands of damaged documents', () => {
    let seed = 12345;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const alphabet = '{}[]",:\\ \n0123456789-+.eEtrufalsn"abcä';
    let disagreements = 0;
    for (let i = 0; i < 4000; i++) {
      const source = i % 2 === 0 ? zaiText.slice(0, 400) : '{"a":[1,2,{"b":"c\\n"}],"d":null,"e":-1.5e3}';
      let text = source;
      for (let k = next(3) + 1; k > 0; k--) {
        const at = next(text.length + 1);
        const op = next(3);
        if (op === 0) text = text.slice(0, at) + text.slice(at + 1);
        else if (op === 1) text = text.slice(0, at) + alphabet[next(alphabet.length)] + text.slice(at);
        else text = text.slice(0, at) + alphabet[next(alphabet.length)] + text.slice(at + 1);
      }
      let valid = true;
      try {
        JSON.parse(text);
      } catch {
        valid = false;
      }
      if ((jsonErrorOffset(text) === null) !== valid) disagreements++;
    }
    expect(disagreements).toBe(0);
  });
});

describe('18: File | schemaVersion greater than supported -> best effort, read-only, banner (SCHEMA 1)', () => {
  it.each([2, 3, 99])('schemaVersion %d', (version) => {
    const doc = JSON.parse(zaiText);
    doc.schemaVersion = version;
    doc.futureRoot = { shape: 'unknown' };
    doc.providers[0].futureField = 1;
    const r = parse(JSON.stringify(doc));
    expect(SUPPORTED_SCHEMA_VERSION).toBe(1);
    expect(r.readOnly).toBe(true);
    expect(r.fileValid).toBe(true);
    expect(r.schemaVersion).toBe(version);
    expect(r.providers).toHaveLength(1);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.diagnostics).toEqual([
      { level: 'warning', path: '/schemaVersion', code: 'schema-version-newer', message: expect.stringContaining(`schemaVersion ${version}`) },
    ]);
    expect(r.diagnostics[0]!.message).toContain('will not be modified');
  });
  it('version 1 is not read-only', () => {
    expect(parse(zaiText).readOnly).toBe(false);
    expect(parse(zaiText).schemaVersion).toBe(1);
  });
});

// Review L18: a file that is unusable as a whole still hands back its root, so a caller can show or keep it.
describe('a file unusable as a whole still returns the parsed root (SCHEMA 1)', () => {
  it.each<[string, string, string, number | null]>([
    ['schemaVersion 0', '{"schemaVersion":0,"providers":[],"x":1}', 'invalid-schema-version', null],
    ['schemaVersion 1.5', '{"schemaVersion":1.5,"providers":[],"x":1}', 'invalid-schema-version', null],
    ['schemaVersion a string', '{"schemaVersion":"1","providers":[],"x":1}', 'invalid-schema-version', null],
    ['providers an object', '{"schemaVersion":1,"providers":{},"x":1}', 'invalid-providers', 1],
    ['providers missing', '{"schemaVersion":1,"x":1}', 'invalid-providers', 1],
  ])('%s', (_label, text, code, version) => {
    const r = parse(text);
    expect(r.fileValid).toBe(false);
    expect(r.diagnostics[0]!.code).toBe(code);
    expect(r.providers).toEqual([]);
    expect(r.root).toEqual(JSON.parse(text));
    expect(r.schemaVersion).toBe(version);
  });

  it('too many providers returns the root and the version too', () => {
    const text = JSON.stringify({ schemaVersion: 1, providers: new Array(101).fill({ id: 'x' }), keep: true });
    const r = parse(text);
    expect(r.diagnostics[0]!.code).toBe('too-many-providers');
    expect(r.schemaVersion).toBe(1);
    expect((r.root as any).keep).toBe(true);
  });

  it('text that is not JSON, or a root that is not an object, has no root', () => {
    expect(parse('{').root).toBeNull();
    expect(parse('[]').root).toBeNull();
    expect(parse('"x"').root).toBeNull();
  });
});

describe('the raw JSON is kept untouched (SCHEMA 1: read-modify-write, disabled entries byte for byte)', () => {
  it('every provider carries its element exactly as JSON.parse produced it, also after normalization', () => {
    const doc = JSON.parse(zaiText);
    doc.providers[0].protocols[1].baseUrl = 'https://api.z.ai/api/anthropic/v1/';
    doc.providers[0].envKey = 'ZAI_API_KEY';
    doc.providers[0].unknownThing = { nested: [1, { a: null }] };
    doc.providers[0].protocols[0].unknownThing = [];
    doc.providers[0].models.list[0].price = { in: 1 }; // invalid: dropped in config, kept in raw
    doc.providers.push({ id: 'BAD', name: 'Broken', apiKey: 'sk-x', protocols: 'nope', future: 1 });
    doc.providers.push(42);
    const text = JSON.stringify(doc);
    const r = parse(text);
    const fresh = JSON.parse(text);
    expect(r.providers.map((p) => p.raw)).toEqual(fresh.providers);
    expect(r.root).toEqual(fresh);
    expect(r.providers[0]!.config!.protocols[1]!.baseUrl).toBe('https://api.z.ai/api/anthropic'); // sanitized copy is normalized...
    expect((r.providers[0]!.raw as any).protocols[1].baseUrl).toBe('https://api.z.ai/api/anthropic/v1/'); // ...the raw is not
    expect(r.providers[0]!.config!.envKey).toEqual(['ZAI_API_KEY']);
    expect((r.providers[0]!.raw as any).envKey).toBe('ZAI_API_KEY');
  });

  it('raw is the same object as the element of root.providers', () => {
    const r = parse(zaiText + '\n');
    expect(r.providers[0]!.raw).toBe((r.root as any).providers[0]);
  });

  it('unknown fields stay in raw at every level', () => {
    const doc = JSON.parse(zaiText);
    doc.top = 1;
    doc.providers[0].p = 2;
    doc.providers[0].protocols[0].pr = 3;
    doc.providers[0].quirks.q = 4;
    doc.providers[0].models.m = 5;
    doc.providers[0].models.list[0].e = 6;
    doc.providers[0].families[0].f = 7;
    doc.providers[0].families[0].reasoning.r = 8;
    doc.providers[0].models.list[0].price.pp = 9;
    const r = parse(JSON.stringify(doc));
    expect(r.root).toEqual(doc);
    expect(r.providers[0]!.raw).toEqual(doc.providers[0]);
    expect(r.providers[0]!.disabled).toBeNull();
  });

  it('the sanitized config is a separate structure: changing it does not change raw', () => {
    const r = parse(zaiText);
    const config = r.providers[0]!.config as any;
    const rawBefore = JSON.stringify(r.providers[0]!.raw);
    config.protocols[0].baseUrl = 'changed';
    config.models.list.length = 0;
    config.envKey.push('X');
    expect(JSON.stringify(r.providers[0]!.raw)).toBe(rawBefore);
  });
});

describe('providers keep their place', () => {
  it('index follows the file, ids and names are best effort, disabled ones stay listed', () => {
    const doc = JSON.parse(zaiText);
    doc.providers.push({ id: 'Bad Id', name: 'Name\u0007 with control', protocols: [] }, claudeText && JSON.parse(claudeText).providers[0]);
    const r = parse(JSON.stringify(doc));
    expect(r.providers.map((p) => [p.index, p.id, p.disabled?.code ?? null])).toEqual([
      [0, 'z.ai', null],
      [1, null, 'invalid-field'],
      [2, 'anthropic', null],
    ]);
    expect(r.providers[1]!.name).toBe('Name? with control');
    expect(findProvider(r.providers, 'anthropic')!.index).toBe(2);
    expect(findProvider(r.providers, 'nope')).toBeUndefined();
    expect(enabledProviders(r).map((p) => p.id)).toEqual(['z.ai', 'anthropic']);
  });

  it('a name from the file is cut to 80 characters and cleaned for display', () => {
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: '\u001b[31m' + 'n'.repeat(200), protocols: [] }] }));
    expect(r.providers[0]!.name!.startsWith('?[31m')).toBe(true);
    expect(r.providers[0]!.name!.length).toBeLessThanOrEqual(83);
  });

  it('findProvider does not mistake prototype names for ids', () => {
    const r = parse(zaiText);
    expect(findProvider(r.providers, 'constructor')).toBeUndefined();
    expect(findProvider(r.providers, '__proto__')).toBeUndefined();
  });

  it('messages name the provider', () => {
    const doc = JSON.parse(zaiText);
    doc.providers[0].families[0].match = 'a/b';
    const r = parse(JSON.stringify(doc));
    expect(r.diagnostics[0]!.message.startsWith('provider "z.ai": ')).toBe(true);
    const unnamed = parse(JSON.stringify({ schemaVersion: 1, providers: [{ id: 'BAD' }] }));
    expect(unnamed.diagnostics[0]!.message.startsWith('provider #0: ')).toBe(true);
  });
});

describe('reading from disk (SCHEMA 1, read only)', () => {
  it('a missing file is "first run or migration", not an empty setup', () => {
    const dir = tempDir();
    expect(loadProvidersFile(join(dir, 'providers.json'))).toEqual({ status: 'missing', path: join(dir, 'providers.json') });
  });

  it('a file loads, with the mtime and size a writer will compare against', () => {
    const dir = tempDir();
    const file = join(dir, 'providers.json');
    writeFileSync(file, zaiText);
    const r = loadProvidersFile(file);
    expect(r.status).toBe('loaded');
    if (r.status !== 'loaded') return;
    expect(r.path).toBe(file);
    expect(r.result.providers).toHaveLength(1);
    expect(r.result.diagnostics).toEqual([]);
    expect(r.stat.size).toBe(Buffer.byteLength(zaiText));
    expect(r.stat.mtimeMs).toBeGreaterThan(0);
  });

  it('is found through the path function and an explicit environment', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'providers.json'), claudeText);
    const r = loadProvidersFile(providersFilePath({ CODEEP_CONFIG_DIR: dir }, join(dir, 'no-home-here')));
    expect(r.status).toBe('loaded');
  });

  it('options reach parse', () => {
    const dir = tempDir();
    const doc = JSON.parse(zaiText);
    doc.providers[0].protocols = [{ protocol: 'gemini', baseUrl: 'https://g.example' }];
    writeFileSync(join(dir, 'providers.json'), JSON.stringify(doc));
    const r = loadProvidersFile(join(dir, 'providers.json'), { client: 'cli' });
    expect(r.status === 'loaded' && r.result.providers[0]!.disabled?.code).toBe('protocol-not-implemented');
  });

  it('a directory, a file over 1 MiB, invalid UTF-8: unreadable, with a message and no content', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'asdir'));
    const dirResult = loadProvidersFile(join(dir, 'asdir'));
    expect(dirResult.status).toBe('unreadable');

    writeFileSync(join(dir, 'big.json'), ' '.repeat(MAX_FILE_BYTES + 1));
    const big = loadProvidersFile(join(dir, 'big.json'));
    expect(big.status === 'unreadable' && big.diagnostics[0]!.code).toBe('file-too-large');

    writeFileSync(join(dir, 'latin1.json'), Buffer.from([0x7b, 0x22, 0xe4, 0x22, 0x3a, 0x31, 0x7d]));
    const bad = loadProvidersFile(join(dir, 'latin1.json'));
    expect(bad.status === 'unreadable' && bad.diagnostics[0]!.message).toContain('not valid UTF-8');
  });

  // Review L10: the limit is "at most 1 MiB": a file of exactly that size loads, one byte more does not.
  it('a file of exactly 1 MiB loads; one byte more is too large (also through the file reader)', () => {
    const dir = tempDir();
    const head = '{"schemaVersion":1,"providers":[]}';
    const exact = head + ' '.repeat(MAX_FILE_BYTES - head.length);
    expect(Buffer.byteLength(exact)).toBe(MAX_FILE_BYTES);
    writeFileSync(join(dir, 'exact.json'), exact);
    const ok = loadProvidersFile(join(dir, 'exact.json'));
    expect(ok.status === 'loaded' && ok.result.fileValid).toBe(true);
    expect(ok.status === 'loaded' && ok.stat.size).toBe(MAX_FILE_BYTES);
    writeFileSync(join(dir, 'over.json'), exact + ' ');
    const over = loadProvidersFile(join(dir, 'over.json'));
    expect(over.status === 'unreadable' && over.diagnostics[0]!.code).toBe('file-too-large');
  });

  // The two failures of the file system that are not "no such file": reported, never thrown.
  it('a path below a regular file cannot be read (ENOTDIR): unreadable, not missing', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'plain.txt'), 'x');
    const r = loadProvidersFile(join(dir, 'plain.txt', 'providers.json'));
    expect(r.status).toBe('unreadable');
    expect(r.status === 'unreadable' && r.diagnostics[0]!.message).toContain('cannot be read');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file without read permission is unreadable, and the message holds no content', () => {
    const dir = tempDir();
    const file = join(dir, 'providers.json');
    writeFileSync(file, minimal({ secretLooking: 'sentinel-content' }));
    chmodSync(file, 0o000);
    try {
      const r = loadProvidersFile(file);
      expect(r.status).toBe('unreadable');
      expect(JSON.stringify(r)).not.toContain('sentinel-content');
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it('a file with a byte order mark loads', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'providers.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(minimal())]));
    const r = loadProvidersFile(join(dir, 'providers.json'));
    expect(r.status === 'loaded' && r.result.providers).toHaveLength(1);
  });

  it('a symlink to the file loads (a dotfile manager may have made it one)', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'real.json'), minimal());
    symlinkSync(join(dir, 'real.json'), join(dir, 'link.json'));
    expect(loadProvidersFile(join(dir, 'link.json')).status).toBe('loaded');
  });

  // Review m11: SCHEMA 1 reads a missing file as first run or migration. A link whose target is absent is not a
  // missing file (the dotfile directory may be on a volume that is not mounted): a writer must not create a file over it.
  it('a dangling symlink is unreadable, not missing: nothing may be migrated over a link', () => {
    const dir = tempDir();
    symlinkSync(join(dir, 'nowhere.json'), join(dir, 'dangling.json'));
    const r = loadProvidersFile(join(dir, 'dangling.json'));
    expect(r.status).toBe('unreadable');
    // the words of SCHEMA 1: "the message says the link points to a file that does not exist"
    expect(r.status === 'unreadable' && r.diagnostics[0]!.message).toContain('the link points to a file that does not exist');
    expect(loadProvidersFile(join(dir, 'really-nothing.json')).status).toBe('missing');
  });

  it('never writes: the file is byte for byte what it was', () => {
    const dir = tempDir();
    const file = join(dir, 'providers.json');
    const odd = '{"schemaVersion":1,\n"providers":[{"id":"BAD","protocols":[]}],"future":1}';
    writeFileSync(file, odd);
    loadProvidersFile(file);
    expect(readFileSync(file, 'utf8')).toBe(odd);
  });
});
