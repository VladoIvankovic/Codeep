import { bg, fg, visibleLength } from '../ansi';
import { getPalette } from '../palette';
import type { Screen } from '../Screen';
import { botPixels, type BotState } from './mascot';

type RGB = [number, number, number];

// Half-width of each row from crown to trunk. Keep the upper canopy solid.
const firs = [
  [5, 16, [0, 1, 1, 2, 1, 2, 3, 0]],
  [13, 13, [0, 1, 1, 2, 1, 2, 3, 2, 3, 4, 0]],
  [41, 6, [0, 1, 1, 2, 1, 2, 3, 2, 3, 0]]
] as const;

export const SCENE_WIDTH = 44;
export const SCENE_ROWS = 12;

function terrain(light: boolean) {
  const palette: RGB[] = light
    ? [[255, 250, 240], [255, 103, 46], [255, 182, 108], [253, 136, 84], [214, 76, 55], [141, 49, 54], [44, 34, 50], [255, 250, 240]]
    : [[17, 20, 37], [255, 244, 201], [68, 66, 117], [101, 86, 151], [66, 60, 118], [43, 45, 86], [9, 13, 28], [255, 235, 187]];
  return Array.from({length: SCENE_ROWS * 2}, (_, y) => Array.from({length: SCENE_WIDTH}, (_, x) => {
    let c = 0;
    if (!light && y < 9 && (x*37 + y*13) % 61 === 7) c = 7;
    if (y >= 7 && x > 12 - (y-7)*2) c = 2;
    if ((x-20)**2 + (y-9)**2 <= 59) c = 1;
    if (y === 6 && x > 28 && x < 41) c = 0;
    if (y >= Math.min(9+Math.abs(x-12),12+Math.abs(x-23),7+Math.abs(x-37))) c = 3;
    if (y >= 14+Math.round(2*Math.cos(x*.41)) && x+y > 21) c = 4;
    if (y >= 18+Math.round(2*Math.sin(x*.31)) && x+y > 23) c = 5;
    if (y >= Math.min(18+Math.max(0,27-x),14+Math.abs(x-43))) c = 6;
    for (const [center, top, crown] of firs) {
      const row = y - top;
      if (row >= 0 && row < crown.length && Math.abs(x - center) <= crown[row]) c = 6;
    }
    return c === 0 ? undefined : palette[c];
  }));
}

const night = terrain(false);
const day = terrain(true);

export function fitsScene(width: number, rows: number, depth: number, lines: readonly {text: string}[]): boolean {
  return depth >= 8 && rows >= Math.max(SCENE_ROWS, lines.length + 3) && width >= 84
    && lines.every(line => visibleLength(line.text) <= width - SCENE_WIDTH - 5);
}

export function drawWelcomeScene(screen: Pick<Screen, 'write'>, x: number, y: number, state: BotState,
  background = process.env.COLORFGBG?.split(';').pop()) {
  const grid = background && ['7', '15'].includes(background) ? day : night;
  const colors = getPalette();
  const tiles: Record<string, readonly [number, number, number]> = {
    T: colors.tileTeal, R: colors.primary, K: colors.botFace, Y: colors.tileAmber,
  };
  const sprite = botPixels(state);
  const pixel = (row: number, col: number) => tiles[sprite[row - 9]?.[col - 26]] ?? grid[row][col];
  for (let row = 0; row < SCENE_ROWS; row++) {
    for (let col = 0; col < SCENE_WIDTH; col++) {
      const top = pixel(row * 2, col);
      const bottom = pixel(row * 2 + 1, col);
      if (!top && !bottom) continue;
      // A cell with both halves paints the upper one as its background: Terminal leaves a
      // strip above a block glyph when the line is taller than the font, and that strip
      // must show the upper pixel, not a seam of the lower one.
      if (top && bottom) screen.write(x + col, y + row, '▄', fg.rgb(...bottom) + bg.rgb(...top));
      else if (top) screen.write(x + col, y + row, '▀', fg.rgb(...top));
      else screen.write(x + col, y + row, '▄', fg.rgb(...bottom!));
    }
  }
}
