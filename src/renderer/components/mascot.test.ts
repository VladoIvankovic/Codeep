import { afterEach, describe, it, expect } from 'vitest';
import {
  MASCOT_WIDTH,
  MASCOT_HEIGHT,
  MASCOT_GAP,
  MASCOT_FRAMES,
  TILE_ROLE,
  layoutLogoWithMascot,
  introMascotFrame,
  mascotText,
  drawMascot,
  drawTileStrip,
  type MascotFrame,
} from './mascot';
import { LOGO_LINES, LOGO_HEIGHT } from './uiConstants';
import { visibleLength } from '../ansi';
import { palette, resetPalette, setPalette } from '../palette';

const LOGO_WIDTH = LOGO_LINES[0].length;
const PAIR_WIDTH = MASCOT_WIDTH + MASCOT_GAP + LOGO_WIDTH;

afterEach(() => { resetPalette(); });

/** A frame back to its pixels, two rows per line, `.` for nothing: the inverse of the half-block packing. */
function pixelsOf(frame: MascotFrame): string[] {
  const rows: string[] = [];
  for (const line of frame) {
    let top = '';
    let bottom = '';
    for (const cell of line) {
      top += cell.ch === '█' || cell.ch === '▀' ? cell.fg : '.';
      bottom += cell.ch === '█' || cell.ch === '▄' ? cell.fg : cell.ch === '▀' ? (cell.bg ?? '.') : '.';
    }
    rows.push(top, bottom);
  }
  return rows;
}

/**
 * The face as "Codeep Maskot V4.svg" draws it, one letter per 60-unit pixel (a tile is 2 × 2): R red, Y amber,
 * T teal. Written out from the SVG, not from mascot.ts, so a wrong tile or a wrong position shows.
 */
const SVG_PIXELS = [
  '....RRYYTT........TTYYRR....',
  '....RRYYTT........TTYYRR....',
  '....YY................YY....',
  '....YY................YY....',
  '....TT..YYRR....RRYY..TT....',
  '....TT..YYRR....RRYY..TT....',
  '........TTYY....YYTT........',
  'YYRR....TTYY....YYTT....RRYY',
  'YYRR....................RRYY',
  'TTYY....................YYTT',
  'TTYY....................YYTT',
  '............................',
  '....TT...TTYYRRYYTT...TT....',
  '....TT...TTYYRRYYTT...TT....',
  '....YY................YY....',
  '....YY................YY....',
  '....RRYYTT........TTYYRR....',
  '....RRYYTT........TTYYRR....',
];

/** idle with both eyes (rows 4–7, columns 8–11 and 16–19) moved `dx` pixels and cut to `rowsKept`. */
function idleWithEyes(dx: number, rowsKept: number[]): string[] {
  const rows = SVG_PIXELS.map(r => [...r]);
  const eyeCols = [8, 9, 10, 11, 16, 17, 18, 19];
  for (let row = 4; row <= 7; row++) for (const col of eyeCols) rows[row][col] = '.';
  for (const row of rowsKept) for (const col of eyeCols) rows[row][col + dx] = SVG_PIXELS[row][col];
  return rows.map(r => r.join(''));
}

describe('MASCOT_FRAMES', () => {
  it('is 28 columns × 9 lines', () => {
    expect(MASCOT_WIDTH).toBe(28);
    expect(MASCOT_HEIGHT).toBe(9);
  });

  it.each(Object.entries(MASCOT_FRAMES))('%s has 9 lines of exactly 28 cells', (_name, frame) => {
    expect(frame).toHaveLength(MASCOT_HEIGHT);
    for (const line of frame) expect(line).toHaveLength(MASCOT_WIDTH);
    for (const text of mascotText(frame)) {
      // Code units AND display columns: callers use `.length` as the width.
      expect(text.length).toBe(MASCOT_WIDTH);
      expect(visibleLength(text)).toBe(MASCOT_WIDTH);
    }
  });

  it('draws the idle face exactly as the SVG does, tile by tile', () => {
    expect(pixelsOf(MASCOT_FRAMES.idle)).toEqual(SVG_PIXELS);
  });

  it('packs two pixels into a cell the way a half block does', () => {
    // top only, bottom only, both the same, both different; and nothing at all.
    const cells = MASCOT_FRAMES.idle.flat();
    expect(cells.find(c => c.ch === '▀' && c.bg === null)).toBeDefined();
    expect(cells.find(c => c.ch === '▄')).toBeDefined();
    expect(cells.find(c => c.ch === '█' && c.bg === null)).toBeDefined();
    expect(cells.find(c => c.ch === '▀' && c.bg !== null && c.fg !== c.bg)).toBeDefined();
    expect(cells.filter(c => c.ch === ' ').every(c => c.fg === null && c.bg === null)).toBe(true);
    // never a foreground-less glyph
    expect(cells.filter(c => c.ch !== ' ').every(c => c.fg !== null)).toBe(true);
  });

  it('looks left and right by moving each eye one pixel', () => {
    expect(pixelsOf(MASCOT_FRAMES.lookLeft)).toEqual(idleWithEyes(-1, [4, 5, 6, 7]));
    expect(pixelsOf(MASCOT_FRAMES.lookRight)).toEqual(idleWithEyes(1, [4, 5, 6, 7]));
  });

  it('blinks by squashing each eye to its two middle pixel rows', () => {
    expect(pixelsOf(MASCOT_FRAMES.blink)).toEqual(idleWithEyes(0, [5, 6]));
  });

  it.each(['lookLeft', 'lookRight', 'blink'] as const)('%s differs from idle only on lines 2 and 3 (the eyes)', (name) => {
    const frame = MASCOT_FRAMES[name];
    for (let i = 0; i < MASCOT_HEIGHT; i++) {
      if (i === 2 || i === 3) expect(frame[i]).not.toEqual(MASCOT_FRAMES.idle[i]);
      else expect(frame[i]).toEqual(MASCOT_FRAMES.idle[i]);
    }
  });

  it('has four distinct frames, in glyphs as well as in tiles', () => {
    const frames = Object.values(MASCOT_FRAMES);
    expect(new Set(frames.map(f => JSON.stringify(f))).size).toBe(4);
    expect(new Set(frames.map(f => mascotText(f).join('\n'))).size).toBe(4);
  });
});

describe('drawMascot', () => {
  type Write = { x: number; y: number; text: string; style: string };
  function record(): { writes: Write[]; screen: Parameters<typeof drawMascot>[0] } {
    const writes: Write[] = [];
    return { writes, screen: { write: (x, y, text, style = '') => { writes.push({ x, y, text, style }); } } };
  }

  it('writes one cell per glyph at its place, and leaves blanks alone', () => {
    const { writes, screen } = record();
    drawMascot(screen, 10, 3, MASCOT_FRAMES.idle);
    const glyphs = MASCOT_FRAMES.idle.flat().filter(c => c.ch !== ' ').length;
    expect(writes).toHaveLength(glyphs);
    for (const w of writes) {
      const cell = MASCOT_FRAMES.idle[w.y - 3][w.x - 10];
      expect(w.text).toBe(cell.ch);
    }
    expect(writes.every(w => w.text !== ' ')).toBe(true);
  });

  it('paints each tile in its palette role, the second tile of a cell as the background', () => {
    const { writes, screen } = record();
    drawMascot(screen, 0, 0, MASCOT_FRAMES.idle);
    const fgOf = { R: '\x1b[38;2;240;42;48m', Y: '\x1b[38;2;255;178;15m', T: '\x1b[38;2;0;175;185m' };
    const bgOf = { R: '\x1b[48;2;240;42;48m', Y: '\x1b[48;2;255;178;15m', T: '\x1b[48;2;0;175;185m' };
    let withBackground = 0;
    for (const w of writes) {
      const cell = MASCOT_FRAMES.idle[w.y][w.x];
      expect(w.style).toBe(fgOf[cell.fg!] + (cell.bg ? bgOf[cell.bg] : ''));
      if (cell.bg) withBackground++;
    }
    expect(withBackground).toBeGreaterThan(0);
  });

  it('follows the palette, so an Omarchy theme recolours it', () => {
    setPalette({ primary: [10, 11, 12], tileAmber: [20, 21, 22], tileTeal: [30, 31, 32] });
    const { writes, screen } = record();
    drawMascot(screen, 0, 0, MASCOT_FRAMES.idle);
    const all = writes.map(w => w.style).join('');
    const rgbOf = { R: '10;11;12', Y: '20;21;22', T: '30;31;32' } as const;
    // Which tiles the frame paints as a foreground and which as a background (red is never one in this face).
    const cells = MASCOT_FRAMES.idle.flat();
    const asForeground = new Set(cells.filter(c => c.ch !== ' ').map(c => c.fg!));
    const asBackground = new Set(cells.filter(c => c.bg).map(c => c.bg!));
    expect([...asForeground].sort()).toEqual(['R', 'T', 'Y']);
    expect([...asBackground].sort()).toEqual(['T', 'Y']);
    for (const tile of asForeground) expect(all).toContain(`\x1b[38;2;${rgbOf[tile]}m`);
    for (const tile of asBackground) expect(all).toContain(`\x1b[48;2;${rgbOf[tile]}m`);
    // none of the default tile colours is left
    for (const rgb of ['240;42;48', '255;178;15', '0;175;185']) expect(all).not.toContain(rgb);
  });

  it('maps each tile to the role that carries the logo colour', () => {
    expect(TILE_ROLE).toEqual({ R: 'primary', Y: 'tileAmber', T: 'tileTeal' });
  });
});

describe('drawTileStrip', () => {
  it('writes `width` full blocks, two columns per tile, red amber teal amber', () => {
    const writes: Array<{ x: number; y: number; text: string; style: string }> = [];
    drawTileStrip({ write: (x, y, text, style = '') => { writes.push({ x, y, text, style }); } }, 5, 2, 17);
    expect(writes.map(w => [w.x, w.y, w.text])).toEqual(Array.from({ length: 17 }, (_, i) => [5 + i, 2, '█']));
    const order = [palette.primary, palette.tileAmber, palette.tileTeal, palette.tileAmber];
    expect(writes.map(w => w.style)).toEqual(Array.from({ length: 17 }, (_, i) => order[Math.floor(i / 2) % 4]));
  });

  it('follows the palette', () => {
    setPalette({ tileTeal: [1, 2, 3] });
    const writes: string[] = [];
    drawTileStrip({ write: (_x, _y, _t, style = '') => { writes.push(style); } }, 0, 0, 12);
    expect(writes[4]).toBe('\x1b[38;2;1;2;3m');
    expect(writes[5]).toBe('\x1b[38;2;1;2;3m');
  });
});

describe('layoutLogoWithMascot', () => {
  it('puts the mascot left of the wordmark with a 3-column gap, centred as a pair', () => {
    const layout = layoutLogoWithMascot(120);
    expect(layout.mascotX).toBe(Math.floor((120 - PAIR_WIDTH) / 2));
    expect(layout.logoX - layout.mascotX!).toBe(MASCOT_WIDTH + 3);
    // Equal margins either side (± 1 for odd leftovers).
    const right = 120 - (layout.logoX + LOGO_WIDTH);
    expect(Math.abs(right - layout.mascotX!)).toBeLessThanOrEqual(1);
  });

  it('centres the wordmark on the mascot lines, leaving the line under it for the tile strip', () => {
    const layout = layoutLogoWithMascot(120);
    expect(LOGO_HEIGHT).toBe(4);
    expect(layout.logoDy).toBe(2);
    expect(layout.logoDy + LOGO_HEIGHT + 1).toBeLessThanOrEqual(MASCOT_HEIGHT);
    expect(layout.height).toBe(MASCOT_HEIGHT);
  });

  it('keeps the mascot at exactly mascot + gap + wordmark + 4 columns', () => {
    const layout = layoutLogoWithMascot(PAIR_WIDTH + 4);
    expect(layout.mascotX).toBe(2);
    expect(layout.logoX).toBe(2 + MASCOT_WIDTH + MASCOT_GAP);
  });

  it('drops the mascot one column narrower and centres the wordmark alone', () => {
    const width = PAIR_WIDTH + 3;
    expect(layoutLogoWithMascot(width)).toEqual({
      mascotX: null,
      logoX: Math.floor((width - LOGO_WIDTH) / 2),
      logoDy: 0,
      height: LOGO_HEIGHT,
    });
  });

  it('never places the wordmark at a negative column', () => {
    expect(layoutLogoWithMascot(30).logoX).toBe(0);
  });
});

describe('introMascotFrame', () => {
  const DECRYPT_MS = 1500;

  it('steps the eyes centre → left → centre → right about every 250 ms', () => {
    expect(introMascotFrame(0, DECRYPT_MS)).toBe(MASCOT_FRAMES.idle);
    expect(introMascotFrame(300, DECRYPT_MS)).toBe(MASCOT_FRAMES.lookLeft);
    expect(introMascotFrame(600, DECRYPT_MS)).toBe(MASCOT_FRAMES.idle);
    expect(introMascotFrame(800, DECRYPT_MS)).toBe(MASCOT_FRAMES.lookRight);
    expect(introMascotFrame(1100, DECRYPT_MS)).toBe(MASCOT_FRAMES.idle);
  });

  it('blinks just before the decrypt completes, then opens its eyes', () => {
    expect(introMascotFrame(DECRYPT_MS - 50, DECRYPT_MS)).toBe(MASCOT_FRAMES.blink);
    expect(introMascotFrame(DECRYPT_MS, DECRYPT_MS)).toBe(MASCOT_FRAMES.idle);
  });

  // 1000 ms is Intro.ts's default decrypt: the steps scale, so it still holds
  // centre between the right glance and the blink.
  it.each([1000, DECRYPT_MS])('plays the whole sequence once, with a single blink, over a ~60 FPS %i ms run', (decryptMs) => {
    const seq: MascotFrame[] = [];
    for (let t = 0; t < decryptMs; t += 16) {
      const frame = introMascotFrame(t, decryptMs);
      if (seq[seq.length - 1] !== frame) seq.push(frame);
    }
    const { idle, lookLeft, lookRight, blink } = MASCOT_FRAMES;
    expect(seq).toEqual([idle, lookLeft, idle, lookRight, idle, blink]);
  });

  it('is idle outside the decrypt phase', () => {
    expect(introMascotFrame(-1, DECRYPT_MS)).toBe(MASCOT_FRAMES.idle);
    expect(introMascotFrame(DECRYPT_MS + 500, DECRYPT_MS)).toBe(MASCOT_FRAMES.idle);
  });
});
