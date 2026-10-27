import { describe, expect, it } from 'vitest';
import {
  asciiLowerCase,
  canon,
  compareSpecificity,
  familyPatterns,
  findEntry,
  globMatches,
  matchFamilies,
  patternMatches,
  patternSpecificity,
} from './index';
import type { FamilyEntry, ModelEntry } from './index';

describe('canon (SCHEMA 9.1, revision B: ASCII letters only)', () => {
  // The eleven test vectors of SCHEMA 9.1, row for row, in the order of the table. Every client MUST pass them.
  // The non-ASCII rows hold literal characters; the test 'the three non-ASCII rows hold the code points SCHEMA 9.1 names'
  // below checks their code points, so an editor or a normalisation that changes one of them fails there.
  const VECTORS: Array<[string, string]> = [
    ['anthropic/claude-opus-4.8', 'claude-opus-4-8'],
    ['GLM-5.3', 'glm-5-3'],
    ['Qwen/Qwen3.5-397B-A17B', 'qwen3-5-397b-a17b'],
    ['openai/gpt-6.1-sol', 'gpt-6-1-sol'],
    ['llama3.2:latest', 'llama3-2:latest'],
    ['A/B/C.D', 'c-d'],
    ['models/', ''],
    ['', ''],
    ['ÉCOLE-X', 'École-x'], // ÉCOLE-X -> École-x: the É (U+00C9) is not ASCII and stays upper case
    ['İSTANBUL', 'İstanbul'], // İSTANBUL -> İstanbul: U+0130 is not touched, it does not become i
    ['ΣΑΣ', 'ΣΑΣ'], // ΣΑΣ -> ΣΑΣ: Greek capitals stay, no final sigma
  ];

  it('has all 11 rows of the SCHEMA 9.1 table', () => {
    expect(VECTORS).toHaveLength(11);
    expect(VECTORS.filter(([, out]) => out === '')).toHaveLength(2); // `models/` and the empty string
  });

  it('the three non-ASCII rows hold the code points SCHEMA 9.1 names (U+00C9, U+0130, U+03A3 U+0391 U+03A3), not look-alikes', () => {
    const points = (text: string): number[] => Array.from(text, (ch) => ch.codePointAt(0) as number);
    expect(points(VECTORS[8]![0])).toEqual([0x00c9, ...points('COLE-X')]);
    expect(points(VECTORS[8]![1])).toEqual([0x00c9, ...points('cole-x')]);
    expect(points(VECTORS[9]![0])).toEqual([0x0130, ...points('STANBUL')]);
    expect(points(VECTORS[9]![1])).toEqual([0x0130, ...points('stanbul')]);
    expect(points(VECTORS[10]![0])).toEqual([0x03a3, 0x0391, 0x03a3]);
    expect(points(VECTORS[10]![1])).toEqual([0x03a3, 0x0391, 0x03a3]);
    // and they are the only non-ASCII characters among the 11 rows
    expect(VECTORS.flat().filter((s) => /[^\x00-\x7f]/.test(s))).toHaveLength(6);
  });

  it.each(VECTORS)('canon(%j) is %j', (input, expected) => {
    expect(canon(input)).toBe(expected);
  });

  it('other examples and edge cases', () => {
    expect(canon('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(canon('a/b/c.d')).toBe('c-d');
    expect(canon('trailing/')).toBe('');
    expect(canon('..')).toBe('--');
    expect(canon('/')).toBe('');
    expect(canon('Z/z')).toBe('z');
    expect(canon('@[`{')).toBe('@[`{'); // the characters next to A-Z and a-z in ASCII are not letters
  });

  it('strips at the LAST slash, so a pattern with a slash would collapse (why 9.3 forbids it)', () => {
    expect(canon('anthropic/*')).toBe('*');
    expect(canon('meta-llama/*')).toBe('*');
  });

  it('keeps `*` and every other character of a pattern', () => {
    expect(canon('GPT-6.*')).toBe('gpt-6-*');
    expect(canon('[x]?\\')).toBe('[x]?\\');
  });

  it('is idempotent', () => {
    for (const s of ['Anthropic/Claude-Opus-4.8', 'a.b.c', 'X/Y/Z', 'ÄÖÜ.ß', 'İ.X', '']) {
      expect(canon(canon(s))).toBe(canon(s));
    }
  });

  it('lowercases ASCII letters only: the Unicode lowercase tables are not consulted', () => {
    // U+0130: the built-in maps it to "i" + U+0307, a "simple" mapping to "i"; revision B leaves it alone.
    expect(canon('İ')).toBe('İ');
    expect(canon('İstanbul')).toBe('İstanbul');
    // A Greek capital sigma: the built-in gives a final sigma at the end of a word; revision B leaves it alone.
    expect('ΑΣ'.toLowerCase()).toBe('ας'); // the trap, for the record
    expect(canon('ΑΣ')).toBe('ΑΣ');
    // Latin-1, Latin Extended, Cyrillic, fullwidth, astral capitals: all unchanged
    for (const s of ['ÀÖ', 'ŸŁ', 'ЖД', 'ＡＢ', '\u{1d400}\u{10400}', 'K', 'ſ']) {
      expect(canon(s)).toBe(s);
    }
    // ASCII around them is still lowercased
    expect(canon('ABÉCD')).toBe('abÉcd');
  });

  it('handles non-ASCII and astral characters without throwing', () => {
    expect(canon('日本語/モデル.v2')).toBe('モデル-v2');
    expect(canon('\u{1d400}.x')).toBe('\u{1d400}-x');
    expect(canon('\ud800')).toBe('\ud800'); // lone surrogate
    expect(canon('\ud800X')).toBe('\ud800x');
  });

  it('is linear on a megabyte of capital letters', () => {
    const started = Date.now();
    expect(canon('A'.repeat(1_000_000))).toBe('a'.repeat(1_000_000));
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('asciiLowerCase: A to Z become a to z and nothing else changes (the fast path and the replacing path agree)', () => {
    expect(asciiLowerCase('abc-def')).toBe('abc-def');
    expect(asciiLowerCase('ABC-def')).toBe('abc-def');
    expect(asciiLowerCase('ABC-dÉf')).toBe('abc-dÉf');
    expect(asciiLowerCase('É')).toBe('É');
    const all = Array.from({ length: 0x250 }, (_, i) => String.fromCharCode(i)).join('');
    const expected = all.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
    expect(asciiLowerCase(all)).toBe(expected);
  });
});

const entry = (id: string, extra: Partial<ModelEntry> = {}): ModelEntry => ({ id, ...extra });

describe('findEntry (SCHEMA 9.2)', () => {
  it('step 1: the first entry whose id or alias equals the request exactly (raw, case sensitive)', () => {
    const list = [entry('a'), entry('b', { aliases: ['old-b'] }), entry('B')];
    expect(findEntry(list, 'a')).toMatchObject({ index: 0, via: 'raw' });
    expect(findEntry(list, 'old-b')).toMatchObject({ index: 1, via: 'raw' });
    expect(findEntry(list, 'B')).toMatchObject({ index: 2, via: 'raw' });
  });

  it('step 2: canonical id or canonical alias, recorded as canonical', () => {
    const list = [entry('glm-5.3'), entry('x', { aliases: ['Old.Name'] })];
    expect(findEntry(list, 'z-ai/GLM-5.3')).toMatchObject({ index: 0, via: 'canonical' });
    expect(findEntry(list, 'old-name')).toMatchObject({ index: 1, via: 'canonical' });
  });

  it('raw wins over an earlier canonical candidate', () => {
    const list = [entry('GLM-5.3'), entry('glm-5.3')];
    expect(findEntry(list, 'glm-5.3')).toMatchObject({ index: 1, via: 'raw' });
    expect(findEntry(list, 'Glm-5.3')).toMatchObject({ index: 0, via: 'canonical' });
  });

  it('an entry id does not match dated variants (families do)', () => {
    expect(findEntry([entry('claude-opus-5-5')], 'claude-opus-5-5-20261001')).toBeNull();
  });

  it('vendor prefix and case give different raw ids; the canonical step still finds them', () => {
    const list = [entry('openai/gpt-6.1-sol')];
    expect(findEntry(list, 'gpt-6-1-sol')).toMatchObject({ via: 'canonical' });
  });

  it('returns null for no list, an empty list, or a request that is not a string', () => {
    expect(findEntry(undefined, 'x')).toBeNull();
    expect(findEntry([], 'x')).toBeNull();
    expect(findEntry([entry('x')], undefined as unknown as string)).toBeNull();
  });

  it('ids that are properties of Object.prototype are ordinary ids', () => {
    const list = [entry('constructor'), entry('tostring'), entry('__proto__'), entry('hasOwnProperty')];
    expect(findEntry(list, 'constructor')).toMatchObject({ index: 0, via: 'raw' });
    expect(findEntry(list, 'toString')).toMatchObject({ index: 1, via: 'canonical' });
    expect(findEntry(list, '__proto__')).toMatchObject({ index: 2, via: 'raw' });
    expect(findEntry(list, 'HASOWNPROPERTY')).toMatchObject({ index: 3, via: 'canonical' });
    expect(findEntry([entry('a')], 'constructor')).toBeNull();
    expect(findEntry([entry('a')], '__proto__')).toBeNull();
  });
});

describe('glob matching (SCHEMA 9.3)', () => {
  const table: Array<[string, string, boolean]> = [
    // exactly one id
    ['gpt-6-sol', 'gpt-6-sol', true],
    ['gpt-6-sol', 'gpt-6-sol-20260922', false],
    ['gpt-6-sol', 'gpt-6-1-sol', false],
    // id and dated variants (idMatches)
    ['gpt-6-sol-*', 'gpt-6-sol-20260922', true],
    ['gpt-6-sol-*', 'gpt-6-sol', false],
    ['gpt-6-sol-*', 'gpt-6-1-sol', false],
    // raw prefix
    ['gpt-5*', 'gpt-5', true],
    ['gpt-5*', 'gpt-5-6-sol', true],
    ['gpt-5*', 'gpt-50', true],
    ['gpt-5*', 'gpt-4', false],
    // substring
    ['*non-reasoning*', 'grok-4-fast-non-reasoning', true],
    ['*non-reasoning*', 'grok-4-fast', false],
    // everything
    ['*', 'anything', true],
    ['*', '', true],
    // several stars
    ['a*b*c', 'abc', true],
    ['a*b*c', 'axxbyyc', true],
    ['a*b*c', 'acb', false],
    ['a*a', 'a', false],
    ['a*a', 'aa', true],
    ['**', 'x', true],
    ['*a*', 'bab', true],
    ['*a*', 'bbb', false],
    ['ab*ba', 'aba', false],
    ['ab*ba', 'abba', true],
    // a middle segment must end before the suffix starts
    ['*ab*b', 'ab', false],
    ['*ab*b', 'abb', true],
    ['*ab*b', 'xabxb', true],
    ['a*bc*c', 'abc', false],
    ['a*bc*c', 'abcc', true],
    ['a*bc*c', 'abcxc', true],
    // no other metacharacters: [ ? \ . are literal (the dot has become a dash in canonical ids)
    ['gpt-?', 'gpt-5', false],
    ['gpt-?', 'gpt-?', true],
    ['gpt-[56]', 'gpt-5', false],
    ['gpt-[56]', 'gpt-[56]', true],
    ['a\\*', 'a\\x', true],
    ['a.b', 'axb', false],
  ];
  it.each(table)('globMatches(%j, %j) is %s', (pattern, id, expected) => {
    expect(globMatches(pattern, id)).toBe(expected);
  });

  it('patternMatches canonicalises both sides', () => {
    expect(patternMatches('GPT-6.1-*', 'openai/gpt-6.1-sol')).toBe(true);
    expect(patternMatches('gpt-6-1-sol', 'OpenAI/GPT-6.1-Sol')).toBe(true);
    expect(patternMatches('glm-5.3', 'z-ai/GLM-5-3')).toBe(true);
  });

  it('patternMatches is case-sensitive for non-ASCII capitals, like canon (SCHEMA 9.1): E-acute (U+00C9) is not e-acute (U+00E9)', () => {
    expect(patternMatches('\u00c9COLE-X', '\u00c9cole-x')).toBe(true); // ASCII letters fold, the U+00C9 is the same on both sides
    expect(patternMatches('\u00c9COLE-X', 'ECOLE-X')).toBe(false); // plain E is a different letter
    expect(patternMatches('\u00c9COLE-X', '\u00e9cole-x')).toBe(false); // lower-case e-acute is a different letter
    expect(patternMatches('\u00e9cole-x', '\u00c9COLE-X')).toBe(false);
    expect(patternMatches('\u00c9*', '\u00e9cole')).toBe(false);
    expect(patternMatches('\u00c9*', '\u00c9cole')).toBe(true);
    expect(patternMatches('\u0130STANBUL', 'istanbul')).toBe(false); // U+0130 does not become i
    expect(patternMatches('\u03a3\u0391\u03a3', '\u03c3\u03b1\u03c2')).toBe(false); // Greek capitals do not fold to sigma, alpha, final sigma
  });

  it('does not backtrack catastrophically', () => {
    const id = 'a'.repeat(200_000);
    const pattern = '*a'.repeat(5_000) + '*b';
    const started = Date.now();
    expect(globMatches(pattern, id)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('handles a one megabyte id and a pattern of ten thousand stars', () => {
    expect(globMatches('*'.repeat(10_000), 'x'.repeat(1_000_000))).toBe(true);
    expect(globMatches('x*' + 'y', 'x'.repeat(1_000_000))).toBe(false);
  });
});

describe('specificity (SCHEMA 9.4)', () => {
  it('counts literal characters, not stars', () => {
    expect(patternSpecificity('claude-opus-5-*')).toEqual({ literal: 14, exact: false });
    expect(patternSpecificity('*')).toEqual({ literal: 0, exact: false });
    expect(patternSpecificity('GLM-5.3')).toEqual({ literal: 7, exact: true });
  });

  it('counts code points, not UTF-16 units', () => {
    expect(patternSpecificity('\u{1d400}\u{1d401}*').literal).toBe(2);
  });

  const s = (literal: number, exact: boolean, index: number) => ({ literal, exact, index });
  it('more literal characters wins', () => {
    expect(compareSpecificity(s(5, false, 9), s(4, true, 0))).toBeGreaterThan(0);
  });
  it('exact beats glob at equal literal length', () => {
    expect(compareSpecificity(s(4, true, 0), s(4, false, 9))).toBeGreaterThan(0);
  });
  it('on a full tie the later family wins', () => {
    expect(compareSpecificity(s(4, true, 3), s(4, true, 1))).toBeGreaterThan(0);
    expect(compareSpecificity(s(4, true, 1), s(4, true, 3))).toBeLessThan(0);
  });
  it('is a total order: antisymmetric, transitive, and 0 only for the same index', () => {
    const items = [];
    for (let literal = 0; literal < 4; literal++) {
      for (const exact of [false, true]) {
        for (let index = 0; index < 3; index++) items.push(s(literal, exact, index));
      }
    }
    for (const a of items) {
      for (const b of items) {
        const ab = Math.sign(compareSpecificity(a, b));
        expect(Math.sign(compareSpecificity(b, a)) + ab).toBe(0);
        if (ab === 0) expect(a).toEqual(b);
        for (const c of items) {
          if (ab <= 0 && Math.sign(compareSpecificity(b, c)) <= 0) {
            expect(Math.sign(compareSpecificity(a, c))).toBeLessThanOrEqual(0);
          }
        }
      }
    }
  });
});

describe('matchFamilies', () => {
  const fam = (match: string | string[], extra: Partial<FamilyEntry> = {}): FamilyEntry => ({ match, ...extra });

  it('returns every matching family, least specific first', () => {
    const families = [fam('glm-5-3'), fam('*'), fam(['glm-5-*']), fam('nothing')];
    expect(matchFamilies(families, 'GLM-5.3').map((h) => h.index)).toEqual([1, 2, 0]);
  });

  it('a family takes the best of its matching patterns', () => {
    const families = [fam(['*', 'glm-5-3']), fam('glm-5-*')];
    // family 0 matches through the exact pattern (7 literal, exact) which beats family 1 (6 literal)
    expect(matchFamilies(families, 'glm-5-3').map((h) => h.index)).toEqual([1, 0]);
    // for another id family 0 only matches through "*": least specific
    expect(matchFamilies(families, 'glm-5-4').map((h) => h.index)).toEqual([0, 1]);
  });

  it('identical patterns in two families: the later one is more specific', () => {
    const families = [fam('x', { contextWindow: 1 }), fam('x', { contextWindow: 2 })];
    expect(matchFamilies(families, 'x').map((h) => h.index)).toEqual([0, 1]);
  });

  it('matches the canonical id, so vendor prefixes and dots do not matter', () => {
    expect(matchFamilies([fam('claude-opus-4-8-*')], 'anthropic/Claude-Opus-4.8-20261001')).toHaveLength(1);
  });

  it('no families or no string request: nothing', () => {
    expect(matchFamilies(undefined, 'x')).toEqual([]);
    expect(matchFamilies([fam('*')], undefined as unknown as string)).toEqual([]);
  });

  it('familyPatterns reads a string or an array', () => {
    expect(familyPatterns(fam('a'))).toEqual(['a']);
    expect(familyPatterns(fam(['a', 'b']))).toEqual(['a', 'b']);
    expect(familyPatterns({ match: 5 } as unknown as FamilyEntry)).toEqual([]);
  });

  // Review B40: a non-string member must not reach canon() (it throws on a number).
  it('familyPatterns leaves out members that are not strings, and a family that is not an object has none', () => {
    expect(familyPatterns({ match: ['a', 5, null, undefined, {}, ['b'], 'c'] } as unknown as FamilyEntry)).toEqual(['a', 'c']);
    expect(familyPatterns(null as unknown as FamilyEntry)).toEqual([]);
    expect(familyPatterns('x' as unknown as FamilyEntry)).toEqual([]);
    expect(() => matchFamilies([{ match: [5, null, 'x'] }] as unknown as FamilyEntry[], 'x')).not.toThrow();
    expect(matchFamilies([{ match: [5, null, 'x'] }] as unknown as FamilyEntry[], 'x').map((h) => h.index)).toEqual([0]);
  });
});
