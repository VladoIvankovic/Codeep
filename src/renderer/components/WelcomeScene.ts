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
  const grid = Array.from({length: SCENE_ROWS * 2}, (_, y) => Array.from({length: SCENE_WIDTH}, (_, x) => {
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

  // Bake the campsite into each landscape once. Leave the visor to the live sprite.
  const canvas = light ? palette[5] : palette[4];
  const seam = light ? palette[2] : palette[3];
  for (let y = 5; y < 20; y++) {
    const radius = Math.min(9, Math.floor((y - 5) * 0.9));
    const left = 31 - radius;
    const right = Math.min(42, 34 + radius);
    grid[y].fill(canvas, left, right + 1);
    grid[y][left] = seam;
    if (radius > 1) grid[y].fill(palette[6], left + 1, 31 + radius);
    if (y % 3 === 1) grid[y][right - 1] = light ? seam : palette[7];
  }
  grid[20].fill(palette[6], 17, 43);
  const fire: RGB[] = [[255, 99, 45], [255, 182, 71], [255, 246, 184]];
  for (const [dy, row] of ['.1...', '.0.0.', '0010.', '01210'].entries()) {
    for (const [dx, cell] of [...row].entries()) {
      if (cell !== '.') grid[16 + dy][17 + dx] = fire[Number(cell)];
    }
  }
  grid[14][20] = fire[1];
  return grid;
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
  const pixel = (row: number, col: number) => tiles[sprite[row - 11]?.[col - 25]] ?? grid[row][col];
  for (let row = 0; row < SCENE_ROWS; row++) {
    for (let col = 0; col < SCENE_WIDTH; col++) {
      const top = pixel(row * 2, col);
      const bottom = pixel(row * 2 + 1, col);
      const ink = top ?? bottom;
      if (!ink) continue;
      const paper = top && bottom ? bg.rgb(...bottom) : '';
      screen.write(x + col, y + row, top ? '▀' : '▄', fg.rgb(...ink) + paper);
    }
  }
}
