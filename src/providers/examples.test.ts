/**
 * The two example files and the 44 negative cases of check_examples.py
 * (+ extras) as data. The Python check still runs unchanged against the
 * originals; these are copies in __fixtures__. Revision B added five of the
 * 44: header values with LF, CR and NUL (protocol headers), a LF in
 * request.headers, and a match with 51 patterns; B.1 added two more, a value
 * and a credential header that END in a LF (Python's `$` lets a final LF through).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { parse, validateDocument } from './index';

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');
const json = (name: string): any => JSON.parse(fixture(name));
const pythonLabels: { negativeCount: number; negativeLabels: string[] } = json('python-labels.json');

interface Mutation {
  op: 'set' | 'remove' | 'append';
  path: string;
  value?: unknown;
}
interface NegativeCase {
  label: string;
  fromCheckExamples: boolean;
  mutations: Mutation[];
  strict: { path: string; code: string } | null;
  loader: {
    level: 'error' | 'warning';
    path: string;
    code: string;
    effect: 'provider-disabled' | 'protocol-skipped' | 'entry-ignored' | 'field-dropped' | 'warning-only' | 'read-only';
    absent?: string;
    protocols?: string[];
    families?: number;
    models?: number;
    kind?: string;
  };
}

const segments = (pointer: string): string[] => (pointer === '' ? [] : pointer.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~')));
function walk(doc: any, parts: string[]): any {
  let cur = doc;
  for (const part of parts) cur = cur[Array.isArray(cur) ? Number(part) : part];
  return cur;
}
function apply(doc: any, m: Mutation): void {
  const parts = segments(m.path);
  if (m.op === 'append') {
    walk(doc, parts).push(m.value);
    return;
  }
  const parent = walk(doc, parts.slice(0, -1));
  const last = parts[parts.length - 1]!;
  if (m.op === 'set') parent[Array.isArray(parent) ? Number(last) : last] = m.value;
  else if (Array.isArray(parent)) parent.splice(Number(last), 1);
  else delete parent[last];
}
const mutated = (c: NegativeCase, base = json('zai.json')): any => {
  for (const m of c.mutations) apply(base, m);
  return base;
};

describe('claude.json and zai.json', () => {
  it.each(['claude.json', 'zai.json'])('%s passes both readings with zero diagnostics', (name) => {
    const text = fixture(name);
    const loaded = parse(text);
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.fileValid).toBe(true);
    expect(loaded.readOnly).toBe(false);
    expect(loaded.providers).toHaveLength(1);
    expect(loaded.providers[0]!.disabled).toBeNull();
    expect(validateDocument(JSON.parse(text))).toEqual({ valid: true, errors: [] });
  });

  it.each(['cli', 'mac'] as const)('and with the %s as the client', (client) => {
    for (const name of ['claude.json', 'zai.json']) {
      const r = parse(fixture(name), { client });
      expect(r.diagnostics).toEqual([]);
      expect(r.providers[0]!.disabled).toBeNull();
    }
  });

  it('the sanitized config says what the files say', () => {
    const claude = parse(fixture('claude.json')).providers[0]!.config!;
    expect(claude).toMatchObject({ id: 'anthropic', name: 'Anthropic', kind: 'generic', envKey: ['ANTHROPIC_API_KEY'], flatFee: false, defaultModel: 'claude-opus-5-5' });
    expect(claude.protocols).toEqual([{ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', auth: 'x-api-key', nativeTools: true }]);
    expect(claude.families).toHaveLength(4);
    expect(claude.models.list.map((m) => m.id)).toEqual(['claude-fable-5-1', 'claude-opus-5-5', 'claude-fable-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-6']);
    const zai = parse(fixture('zai.json')).providers[0]!.config!;
    expect(zai).toMatchObject({ id: 'z.ai', flatFee: true, envKey: ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'], quirks: { maxOutputTokens: 131072 }, keyUrl: 'https://z.ai/subscribe' });
    expect(zai.protocols.map((p) => [p.protocol, p.baseUrl, p.auth, p.preferredBy])).toEqual([
      ['openai-chat', 'https://api.z.ai/api/coding/paas/v4', 'bearer', undefined],
      ['anthropic', 'https://api.z.ai/api/anthropic', 'bearer', ['mac']],
    ]);
    expect(JSON.stringify(zai)).not.toMatch(/\bic=/); // the owner removed the referral parameter
  });

  // check_examples.py: "50 patterns and a tab in a header value accepted". The positive side of the two revision-B limits.
  it('the revision B boundaries stay valid in both readings: 50 patterns in a match, a TAB inside a header value', () => {
    const doc = json('zai.json');
    doc.providers[0].families[0].match = Array.from({ length: 50 }, (_, i) => `m${i}`);
    doc.providers[0].protocols[0].headers = { 'X-Title': 'Codeep\tCLI ${ZAI_API_KEY}' };
    expect(doc.providers[0].protocols[0].headers['X-Title']).toContain('\t');
    expect(validateDocument(doc)).toEqual({ valid: true, errors: [] });
    const loaded = parse(JSON.stringify(doc));
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.providers[0]!.disabled).toBeNull();
    expect(loaded.providers[0]!.config!.protocols).toHaveLength(2);
    expect(loaded.providers[0]!.config!.protocols[0]!.headers).toEqual({ 'X-Title': 'Codeep\tCLI ${ZAI_API_KEY}' });
    expect(loaded.providers[0]!.config!.families[0]!.match).toHaveLength(50);
  });

  it('unknown fields at six levels are accepted by both readings (check_examples.py does the same)', () => {
    const doc = json('zai.json');
    doc.futureRoot = 1;
    doc.providers[0].future = { a: 1 };
    doc.providers[0].protocols[0].future = 1;
    doc.providers[0].models.list[0].future = 1;
    doc.providers[0].families[0].reasoning.future = 1;
    doc.providers[0].quirks.future = 1;
    const loaded = parse(JSON.stringify(doc));
    // `reasoning.future` is an unknown key inside reasoning: a warning, not an error, and nothing else
    expect(loaded.diagnostics.map((d) => [d.level, d.code, d.path])).toEqual([['warning', 'unknown-key', '/providers/0/families/0/reasoning/future']]);
    expect(loaded.providers[0]!.disabled).toBeNull();
    expect(loaded.root).toEqual(doc);
    expect(validateDocument(doc)).toEqual({ valid: true, errors: [] });
  });
});

describe('the negative cases of check_examples.py (44) and the extras, as data', () => {
  const data = json('negative-cases.json') as { base: string; cases: NegativeCase[] };

  it('has the 44 cases of the Python check, each exactly once, plus extras', () => {
    expect(data.base).toBe('zai.json');
    expect(data.cases.filter((c) => c.fromCheckExamples)).toHaveLength(44);
    expect(new Set(data.cases.map((c) => c.label)).size).toBe(data.cases.length);
    expect(data.cases.filter((c) => !c.fromCheckExamples).length).toBeGreaterThanOrEqual(3);
  });

  it('the labels are the ones the Python script prints, in its order (python-labels.json lists them)', () => {
    expect(pythonLabels.negativeCount).toBe(44);
    expect(pythonLabels.negativeLabels).toHaveLength(44);
    expect(data.cases.filter((c) => c.fromCheckExamples).map((c) => c.label)).toEqual(pythonLabels.negativeLabels);
    // the seven of revision B and B.1, last among the 44, in the script's order (the two trailing-LF cases sit between
    // 'request.headers value with LF' and 'match with 51 patterns')
    expect(pythonLabels.negativeLabels.slice(37)).toEqual([
      'header value with LF',
      'header value with CR',
      'header value with NUL',
      'request.headers value with LF',
      'header value ending in LF',
      'credential header placeholder then LF',
      'match with 51 patterns',
    ]);
    // the extras come after the 44 and are not in the script
    expect(data.cases.slice(0, 44).every((c) => c.fromCheckExamples)).toBe(true);
    expect(data.cases.slice(44).some((c) => c.fromCheckExamples)).toBe(false);
  });

  it.each(json('negative-cases.json').cases as NegativeCase[])('$label', (c) => {
    const doc = mutated(c);

    // strict reading: what the JSON Schema says
    const strict = validateDocument(doc);
    if (c.strict === null) {
      expect(strict.valid).toBe(true);
    } else {
      expect(strict.valid).toBe(false);
      const hit = strict.errors.find((e) => e.path === c.strict!.path);
      expect(hit, JSON.stringify(strict.errors)).toBeDefined();
      expect(hit!.code).toBe(c.strict.code);
      expect(hit!.level).toBe('error');
    }

    // loader reading: level, path and what happens to the unit
    const r = parse(JSON.stringify(doc));
    const d = r.diagnostics.find((x) => x.path === c.loader.path && x.code === c.loader.code);
    expect(d, JSON.stringify(r.diagnostics)).toBeDefined();
    expect(d!.level).toBe(c.loader.level);
    const p = r.providers[0]!;
    switch (c.loader.effect) {
      case 'provider-disabled':
        expect(p.disabled).not.toBeNull();
        expect(p.config).toBeNull();
        break;
      case 'protocol-skipped':
        expect(p.disabled).toBeNull();
        expect(p.config!.protocols.map((x) => x.protocol)).toEqual(c.loader.protocols);
        break;
      case 'entry-ignored':
        expect(p.disabled).toBeNull();
        if (c.loader.families !== undefined) expect(p.config!.families).toHaveLength(c.loader.families);
        if (c.loader.models !== undefined) expect(p.config!.models.list).toHaveLength(c.loader.models);
        break;
      case 'field-dropped': {
        expect(p.disabled).toBeNull();
        const parts = segments(c.loader.absent!);
        const owner = walk(JSON.parse(JSON.stringify(p.config)), parts.slice(0, -1));
        expect(owner).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(owner, parts[parts.length - 1]!)).toBe(false);
        break;
      }
      case 'warning-only':
        expect(p.disabled).toBeNull();
        expect(p.config!.kind).toBe(c.loader.kind);
        break;
      case 'read-only':
        expect(p.disabled).toBeNull();
        expect(r.readOnly).toBe(true);
        break;
    }
    // whatever happened, the raw JSON is what was in the file
    expect(r.providers[0]!.raw).toEqual(JSON.parse(JSON.stringify(doc)).providers[0]);
  });

  it('a case applied to the first of two providers leaves the second untouched', () => {
    const base = { schemaVersion: 1, providers: [json('zai.json').providers[0], json('claude.json').providers[0]] };
    const c = data.cases.find((x) => x.label === 'literal key in Authorization header')!;
    for (const m of c.mutations) apply(base, m);
    const r = parse(JSON.stringify(base));
    expect(r.providers[1]!.disabled).toBeNull();
    expect(r.providers[1]!.config!.id).toBe('anthropic');
  });
});
