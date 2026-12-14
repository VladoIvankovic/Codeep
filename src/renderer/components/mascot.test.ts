import { afterEach, describe, expect, it, vi } from 'vitest';
import { Screen } from '../Screen';
import { visibleLength, stripAnsi } from '../ansi';
import { palette, resetPalette, setPalette } from '../palette';
import { botPixels, compactMark, drawBot, drawBotDivider, drawSignature, type BotState } from './mascot';
import { WORDMARK_LINES } from './wordmark';

const states: BotState[] = ['ready', 'thinking', 'coding', 'success', 'error', 'sleeping'];
afterEach(() => { resetPalette(); vi.restoreAllMocks(); });

function canvas(colorDepth = 24) {
  const writes: { x: number; y: number; ch: string; ink: string }[] = [];
  return { writes, colorDepth, write: (x: number, y: number, ch: string, ink = '') => { writes.push({ x, y, ch, ink }); } };
}

describe('Deep Bot', () => {
  it('animates the visor only while busy', () => {
    for (const state of states) {
      const first = botPixels(state);
      const next = botPixels(state, 4);
      expect(first.slice(0, 4)).toEqual(next.slice(0, 4));
      expect(first.slice(7)).toEqual(next.slice(7));
      expect(first.join() !== next.join()).toBe(state === 'thinking' || state === 'coding');
    }
  });

  it('keeps its 12 × 9 silhouette and changes its visor, not just its colour', () => {
    const ready = botPixels('ready');
    expect(ready).toEqual([
      '.....TT.....', '..RRRRRRRR..', '.RRRRRRRRRR.', '.RKKKKKKKKR.',
      'TRKYYKKYYKRT', 'TRKYYKKYYKRT', '.RKKKKKKKKR.', '.RRRRRRRRRR.', '..RRR..RRR..',
    ]);
    const mono = states.map(state => {
      const grid = botPixels(state);
      expect(grid).toHaveLength(9);
      expect(grid.every(row => /^[.RTYK]{12}$/.test(row))).toBe(true);
      const shell = (rows: readonly string[]) => rows.map((row, i) => i >= 4 && i <= 6 ? row.slice(0, 2) + row.slice(10) : row);
      expect(shell(grid)).toEqual(shell(ready));
      const screen = canvas(1);
      drawBot(screen, 0, 0, state);
      expect(screen.writes.every(w => w.x >= 0 && w.x < 12 && w.y >= 0 && w.y < 5)).toBe(true);
      return screen.writes.map(w => `${w.x},${w.y}:${w.ch}`).join('|');
    });
    expect(new Set(mono).size).toBe(6);
  });

  it.each([
    ['thinking', 'Y', ['..#...#.', '..#.....', '........']],
    ['coding',   'T', ['.#......', '..#.....', '.#...##.']],
    ['success',  'Y', ['..#...#.', '.##..##.', '........']],
    ['error',    'R', ['#.#..#.#', '.#....#.', '#.#..#.#']],
    ['sleeping', 'Y', ['........', '.##..##.', '........']],
  ] as const)('shows the %s expression even when the visor has no colour', (state, ink, expected) => {
    const visor = botPixels(state).slice(4, 7).map(row => row.slice(2, 10));
    expect(visor.map(row => row.replaceAll('K', '.').replaceAll(ink, '#'))).toEqual(expected);
    const mono = canvas(1);
    drawBot(mono, 0, 0, state);
    const decoded = visor.map((row, i) => Array.from(row, (_, j) => {
      const glyph = mono.writes.find(w => w.x === j + 2 && w.y === Math.floor((i + 4) / 2))?.ch;
      return glyph === '█' || glyph === (i % 2 ? '▄' : '▀') ? '#' : '.';
    }).join(''));
    expect(decoded).toEqual(expected);
  });

  it.each([
    ['coding', '[>_]', 'tileTeal'], ['error', '[X X]', 'primary'],
    ['success', '[^ ^]', 'tileAmber'], ['thinking', '[▮ ·]', 'tileAmber'],
  ] as const)('matches the %s portrait in the compact badge without moving its label', (state, eyes, role) => {
    const screen = { ...canvas(), horizontalLine: vi.fn() };
    drawBotDivider(screen, 3, state);
    expect(screen.writes[0].ch.trim()).toBe(eyes);
    expect(screen.writes[0].ink).toBe(palette[role]);
    expect(screen.writes[1]).toMatchObject({ x: 8, y: 3, ch: 'Deep Bot' });
  });

  it('re-reads the theme for the shell, eyes, ears and half-cell backgrounds', () => {
    const painted = () => {
      const screen = canvas();
      drawBot(screen, 0, 0, 'ready');
      return screen.writes.map(w => w.ink).join('');
    };
    const initial = painted();
    for (const rgb of ['240;42;48', '255;178;15', '0;175;185', '24;24;27']) expect(initial).toContain(rgb);
    setPalette({ primary: [9, 8, 7], botFace: [11, 12, 13] });
    expect(painted()).toContain('\x1b[38;2;9;8;7m');
    expect(painted()).toContain('\x1b[48;2;11;12;13m');
    expect(painted()).not.toContain('24;24;27');
  });
});

describe('prompt signature', () => {
  it('has a three-cell form for the header and terminal help', () => {
    expect(stripAnsi(compactMark())).toBe('>▪▪');
    expect(visibleLength(compactMark())).toBe(3);
  });
  it('packs exactly five red step pixels and two adjacent cursor dots in the 6 × 5 mark', () => {
    const screen = canvas();
    drawSignature(screen, 80, 0, WORDMARK_LINES, 'ready', false);
    const mark = screen.writes.filter(w => w.x < 8).map(w => [w.x - 2, w.y - 1, w.ch, w.ink]);
    expect(mark).toEqual([
      [0, 0, '▀', palette.primary], [1, 0, '▄', palette.primary],
      [1, 1, '▄', palette.primary], [2, 1, '▀', palette.primary],
      [0, 2, '▀', palette.primary], [4, 2, '▪', palette.tileAmber], [5, 2, '▪', palette.tileTeal],
    ]);
  });

  it.each([20, 40, 47, 48, 63, 64, 80])('fits at %i columns with exactly two small cursor dots', width => {
    const screen = canvas();
    drawSignature(screen, width, 2, WORDMARK_LINES, 'ready', true);
    expect(screen.writes.every(w => w.x >= 0 && w.x + w.ch.length <= width && w.y >= 2 && w.y < 7)).toBe(true);
    const dots = screen.writes.filter(w => w.ch === '▪');
    expect(dots.map(w => w.ink)).toEqual(['\x1b[38;2;255;178;15m', '\x1b[38;2;0;175;185m']);
    expect(screen.writes.some(w => w.ch === 'CODEEP')).toBe(width < 48);
    expect(screen.writes.some(w => w.ink.includes('24;24;27'))).toBe(width >= 64);
  });

  it.each([1, 4, 8, 24])('paints at depth %i on both differential and full redraw', depth => {
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const screen = new Screen(depth);
    try {
      drawSignature(screen, 64, 0, WORDMARK_LINES, 'error', false);
      for (const render of [() => screen.render(), () => screen.fullRender()]) {
        out.mockClear();
        render();
        const bytes = String(out.mock.calls[0][0]);
        expect(bytes).toContain('▪');
        expect(bytes.includes('\x1b[38;2;')).toBe(depth === 24);
        expect(bytes.includes('\x1b[48;2;')).toBe(depth === 24);
        expect(bytes.includes('\x1b[38;5;')).toBe(depth === 8);
        expect(bytes.includes('\x1b[48;5;')).toBe(depth === 8);
        expect(/\x1b\[(?:3[0-7]|9[0-7])m/.test(bytes)).toBe(depth === 4);
        expect(/\x1b\[(?:4[0-7]|10[0-7])m/.test(bytes)).toBe(depth === 4);
      }
    } finally { screen.cleanup(); }
  });
});
