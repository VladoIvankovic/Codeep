import { describe, it, expect } from 'vitest';
import { WORDMARK_LINES, pixelText } from './wordmark';
import { visibleLength } from '../ansi';

/** CODEEP as the pixels it is meant to show, one row per pixel row (`#` = pixel), six 5×7 letters and a gap between. */
const ART = [
  '.####..###..####..#####.#####.####.',
  '#.....#...#.#...#.#.....#.....#...#',
  '#.....#...#.#...#.#.....#.....#...#',
  '#.....#...#.#...#.####..####..####.',
  '#.....#...#.#...#.#.....#.....#....',
  '#.....#...#.#...#.#.....#.....#....',
  '.####..###..####..#####.#####.#....',
];

/** Half-block lines back to pixel rows: the inverse of the packing, independent of wordmark.ts. */
function pixelsOf(lines: readonly string[]): string[] {
  const rows: string[] = [];
  for (const line of lines) {
    let top = '';
    let bottom = '';
    for (const ch of line) {
      top += ch === '█' || ch === '▀' ? '#' : '.';
      bottom += ch === '█' || ch === '▄' ? '#' : '.';
    }
    rows.push(top, bottom);
  }
  return rows;
}

describe('WORDMARK_LINES', () => {
  it('is 4 lines of 35 columns, every glyph single-width', () => {
    expect(WORDMARK_LINES).toHaveLength(4);
    for (const line of WORDMARK_LINES) {
      expect(line.length).toBe(35);
      expect(visibleLength(line)).toBe(35);
      expect(line).toMatch(/^[ ▀▄█]+$/);
    }
  });

  it('shows CODEEP, pixel for pixel', () => {
    // Seven pixel rows; the eighth, which pads the last line to two, is empty.
    expect(pixelsOf(WORDMARK_LINES)).toEqual([...ART, '.'.repeat(35)]);
  });

  it('starts and ends on a pixel column, with no blank column on either side', () => {
    for (const col of [0, 34]) expect(WORDMARK_LINES.some(line => line[col] !== ' ')).toBe(true);
  });
});

describe('pixelText', () => {
  it('lays letters out with one blank column between them', () => {
    expect(pixelText('OD').map(line => line.length)).toEqual([11, 11, 11, 11]);
    expect(pixelsOf(pixelText('O'))[0]).toBe('.###.');
  });

  it('refuses a letter it has no bitmap for instead of drawing a hole', () => {
    expect(() => pixelText('CODEEPS')).toThrow(/no bitmap for "S"/);
  });
});
