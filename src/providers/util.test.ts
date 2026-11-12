/**
 * The small helpers behind messages and paths: display-safe text, RFC 6901
 * pointers, "did you mean", and the scanner that says where a JSON text went
 * wrong. Review U02, U04, U06, B30 (boundaries no other test reached).
 */
import { describe, expect, it } from 'vitest';
import { parse, safeText } from './index';
import { closestKey, codePointLength, editDistance, jsonErrorOffset, pointer } from './util';

describe('safeText (exported for display strings, review m8)', () => {
  it('replaces control, escape, bidi and line-separator characters with ?', () => {
    expect(safeText('a\u001b[31mred\u202e!')).toBe('a?[31mred?!');
    expect(safeText('line1\nline2\ttab\u0000nul\u007fdel\u0085nel')).toBe('line1?line2?tab?nul?del?nel');
    expect(safeText('x\u2028y\u2029z\u200bw\u200fv\u2066u\u2069t\ufeffs')).toBe('x?y?z?w?v?u?t?s');
  });

  it('also the invisible and text-shaping characters outside those ranges (review A-4 of 3.5b2): soft hyphen, Arabic letter mark, Mongolian vowel separator, U+2065, U+206A-U+206F, interlinear annotation, tags', () => {
    const odd = [0x00ad, 0x061c, 0x180e, 0x2065, 0x206a, 0x206f, 0xfff9, 0xfffb, 0xe0001, 0xe007f].map((c) => String.fromCodePoint(c));
    expect(safeText(`a${odd.join('')}b`, 100)).toBe(`a${'?'.repeat(odd.length)}b`);
  });

  it('keeps ordinary and non-latin text', () => {
    expect(safeText('GLM-5.3 (Z.AI) čćž 日本語 🙂')).toBe('GLM-5.3 (Z.AI) čćž 日本語 🙂');
  });

  it('cuts after the limit in code points, never in the middle of a pair, and says so', () => {
    expect(safeText('abcdef', 3)).toBe('abc...');
    expect(safeText('abc', 3)).toBe('abc');
    expect(safeText('🙂🙂🙂', 2)).toBe('🙂🙂...');
    expect(safeText('x'.repeat(100)).length).toBe(63);
  });

  it('is reachable from the public module', () => {
    expect(typeof safeText).toBe('function');
  });

  it('a diagnostic path does not carry a terminal escape from a key the user wrote', () => {
    const text = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example', headers: { 'X-A\u001b': 'v' } }] }] });
    const r = parse(text);
    for (const d of r.diagnostics) expect(`${d.path}${d.message}`).not.toContain('\u001b');
  });
});

describe('pointer (RFC 6901)', () => {
  it('escapes ~ as ~0 and / as ~1, in that order', () => {
    expect(pointer('a~b')).toBe('/a~0b');
    expect(pointer('a/b')).toBe('/a~1b');
    expect(pointer('~1')).toBe('/~01'); // a literal "~1" is ~0 then 1, not the escape for "/"
    expect(pointer('a~/b')).toBe('/a~0~1b');
    expect(pointer('/~')).toBe('/~1~0');
  });

  it('joins segments, numbers included, and the empty pointer has no segment', () => {
    expect(pointer('providers', 3, 'id')).toBe('/providers/3/id');
    expect(pointer()).toBe('');
  });

  it('a key with ~ or / in a real diagnostic is escaped (a header name may contain ~)', () => {
    const text = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example', headers: { 'X~Key': 5 } }] }] });
    expect(parse(text).diagnostics.map((d) => d.path)).toContain('/providers/0/protocols/0/headers/X~0Key');
    const supports = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example' }], families: [{ match: 'a', supports: { 'a/b': true } }] }] });
    expect(parse(supports).diagnostics.map((d) => d.path)).toContain('/providers/0/families/0/supports/a~1b');
  });

  it('control characters in a segment are shown as ?, and a long segment is cut', () => {
    expect(pointer('a\nb')).toBe('/a?b');
    expect(pointer('k'.repeat(200)).length).toBe(1 + 80 + 3);
  });
});

describe('closestKey, the "did you mean" of unknown keys', () => {
  it('a case-only difference is always close', () => {
    expect(closestKey('Tools', ['tools', 'images'])).toBe('tools');
    expect(closestKey('CONTEXTWINDOW', ['contextWindow'])).toBe('contextWindow');
  });

  it('at most 2 edits, and at most a third of the longer name', () => {
    expect(closestKey('suports', ['supports'])).toBe('supports'); // 1 edit
    expect(closestKey('abcdef', ['abcdxx'])).toBe('abcdxx'); // 2 edits, 6 letters: a third is 2
    expect(closestKey('abcde', ['abcxx'])).toBeNull(); // 2 edits but 5 letters: a third is 1
  });

  // Review U04: 3 edits are never close, even when the names are long enough for a third to allow them.
  it('three edits are not close, however long the names are', () => {
    expect(editDistance('abcdefghi', 'abcdefxyz')).toBe(3);
    expect(closestKey('abcdefghi', ['abcdefxyz'])).toBeNull();
    expect(closestKey('contextWindowAAA', ['contextWindow'])).toBeNull();
    expect(closestKey('contextWindowAA', ['contextWindow'])).toBe('contextWindow');
  });

  it('the nearest of several wins, the first on a tie; a long key is never matched', () => {
    expect(closestKey('tols', ['tools', 'toolz', 'images'])).toBe('tools');
    expect(closestKey('x'.repeat(65), ['x'.repeat(65)])).toBeNull();
  });

  it('editDistance basics', () => {
    expect(editDistance('', '')).toBe(0);
    expect(editDistance('abc', '')).toBe(3);
    expect(editDistance('kitten', 'sitting')).toBe(3);
  });
});

describe('jsonErrorOffset, the scanner that says where a file went wrong', () => {
  it('null for a valid document', () => {
    expect(jsonErrorOffset('{"a":[1,2,{"b":null}],"c":"d"}')).toBeNull();
    expect(jsonErrorOffset(' \t\r\n[]\r\n')).toBeNull();
  });

  // Review U06: a raw control character inside a string is invalid JSON; the scanner must stop at it.
  it('stops at a raw control character inside a string', () => {
    expect(jsonErrorOffset('{"a":"x\ny"}')).toBe(7);
    expect(jsonErrorOffset('{"a":"x\ty"}')).toBe(7);
    expect(jsonErrorOffset('{"a":"x\u0000y"}')).toBe(7);
    expect(jsonErrorOffset('{"a\n":1}')).toBe(3); // also in a key
    expect(jsonErrorOffset('{"a":"x\\ny"}')).toBeNull(); // the escape is fine
  });

  // Review B30: CR is JSON whitespace; a Windows file must not be reported at its first line break.
  it('treats CR, LF, TAB and space as whitespace between tokens', () => {
    expect(jsonErrorOffset('{\r\n  "a": 1,\r\n}')).toBe(14); // the } after the trailing comma
    expect(jsonErrorOffset('{\r"a"\r:\r1\r}')).toBeNull();
    expect(jsonErrorOffset('[1,\r\n\t 2\r\n]')).toBeNull();
  });

  it('other whitespace is not JSON whitespace', () => {
    expect(jsonErrorOffset('{\u00a0}')).toBe(1);
    expect(jsonErrorOffset('{\u000b}')).toBe(1);
  });

  it('points at the first wrong character', () => {
    expect(jsonErrorOffset('{"a":}')).toBe(5);
    expect(jsonErrorOffset('[1,]')).toBe(3);
    expect(jsonErrorOffset('{"a":1}x')).toBe(7);
    expect(jsonErrorOffset('{')).toBe(1);
    expect(jsonErrorOffset('')).toBe(0);
  });
});

describe('codePointLength counts characters, not UTF-16 units', () => {
  it('pairs count once, a lone surrogate counts once', () => {
    expect(codePointLength('ab')).toBe(2);
    expect(codePointLength('🙂')).toBe(1);
    expect(codePointLength('a🙂b')).toBe(3);
    expect(codePointLength('\ud83d')).toBe(1);
  });
});
