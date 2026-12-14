import { bg, style } from '../ansi';
import { getPalette, palette, type PaletteRole } from '../palette';
import type { Screen } from '../Screen';
import { WORDMARK_LINES } from './wordmark';

// One letter is one square pixel. Two pixel rows share one terminal row.
// Only the visor changes; the antenna, ears and stepped shell stay put.
const VISORS = {
  ready:    ['KYYKKYYK', 'KYYKKYYK', 'KKKKKKKK'],
  thinking: ['KKYKKKYK', 'KKYKKKKK', 'KKKKKKKK'],
  coding:   ['KTKKKKKK', 'KKTKKKKK', 'KTKKKTTK'],
  success:  ['KKYKKKYK', 'KYYKKYYK', 'KKKKKKKK'],
  error:    ['RKRKKRKR', 'KRKKKKRK', 'RKRKKRKR'],
  sleeping: ['KKKKKKKK', 'KYYKKYYK', 'KKKKKKKK'],
} as const;
export type BotState = keyof typeof VISORS;
export type RestingState = Extract<BotState, 'ready' | 'success' | 'error' | 'sleeping'>;

export const BOT_WIDTH = 12;
export const BOT_ROWS = 5;
export function botPixels(state: BotState, frame = 0): readonly string[] {
  const [a, b, c] = VISORS[state];
  const glance = state === 'thinking' && frame >= 4;
  const blink = state === 'coding' && frame >= 4;
  return [
    '.....TT.....',
    '..RRRRRRRR..',
    '.RRRRRRRRRR.',
    '.RKKKKKKKKR.',
    `TR${glance ? 'KYKKKYKK' : a}RT`,
    `TR${glance ? 'KYKKKKKK' : b}RT`,
    `.R${blink ? 'KTKKKKKK' : c}R.`,
    '.RRRRRRRRRR.',
    '..RRR..RRR..',
  ];
}

const TILE = { R: 'primary', Y: 'tileAmber', T: 'tileTeal', K: 'botFace' } as const;
type Tile = keyof typeof TILE;
type Canvas = Pick<Screen, 'write'> & Partial<Pick<Screen, 'colorDepth'>>;

function drawPixels(screen: Canvas, x: number, y: number, pixels: readonly string[]): void {
  const colors = getPalette();
  const tile = (pixel?: string) => pixel && pixel !== '.' && !(pixel === 'K' && screen.colorDepth === 1) ? pixel as Tile : null;
  for (let row = 0; row < pixels.length; row += 2) {
    for (let col = 0; col < pixels[row].length; col++) {
      const top = tile(pixels[row][col]), bottom = tile(pixels[row + 1]?.[col]);
      const ink = top || bottom;
      if (!ink) continue;
      const solid = top && bottom && (top === bottom || screen.colorDepth === 1);
      const paper = !solid && top && bottom ? bg.rgb(...colors[TILE[bottom]]) : '';
      screen.write(x + col, y + row / 2, solid ? '█' : top ? '▀' : '▄', palette[TILE[ink]] + paper);
    }
  }
}

export function drawBot(screen: Canvas, x: number, y: number, state: BotState, frame = 0): void {
  drawPixels(screen, x, y, botPixels(state, frame));
}

/** The same signature in three cells for single-line surfaces. */
export function compactMark(): string {
  return palette.primary + '>' + palette.tileAmber + '▪' + palette.tileTeal + '▪' + style.reset;
}

// The dots are glyphs rather than full tiles: the prompt leads, the cursors trail.
const CHEVRON = ['R..', '.R.', '..R', '.R.', 'R..'];
const MARK_WIDTH = 6;
function drawMark(screen: Canvas, x: number, y: number): void {
  drawPixels(screen, x, y, CHEVRON);
  screen.write(x + 4, y + 2, '▪', palette.tileAmber);
  screen.write(x + 5, y + 2, '▪', palette.tileTeal);
}

/** A five-row signature. Drop the portrait first, then use type instead of clipping the wordmark. */
export function drawSignature(screen: Canvas, width: number, y: number, lines: readonly string[], state: BotState, centered: boolean): void {
  const gap = 3;
  const largeWidth = MARK_WIDTH + gap + WORDMARK_LINES[0].length;
  const large = width >= largeWidth + 4;
  const withBot = width >= largeWidth + 4 + BOT_WIDTH + 4;
  const inkWidth = (large ? largeWidth : MARK_WIDTH + gap + 6) + (withBot ? 4 + BOT_WIDTH : 0);
  const x = centered ? Math.max(0, Math.floor((width - inkWidth) / 2)) : 2;
  drawMark(screen, x, y + 1);
  const textX = x + MARK_WIDTH + gap;
  if (large) lines.forEach((line, i) => screen.write(textX, y + i + 1, line, palette.primary + style.bold));
  else screen.write(textX, y + 2, 'CODEEP', palette.primary + style.bold);
  if (withBot) drawBot(screen, x + largeWidth + 4, y, state);
}

const BADGES = {
  ready: ['[▪ ▪]', 'tileAmber', 'Ready', 'path'],
  thinking: ['[▮ ·]', 'tileAmber', 'Thinking', 'warning'],
  coding: ['[>_]', 'tileTeal', 'Working', 'warning'],
  success: ['[^ ^]', 'tileAmber', 'Verified', 'success'],
  error: ['[X X]', 'primary', 'Error', 'primary'],
  sleeping: ['[- -]', 'tileAmber', 'Paused', 'hint'],
} satisfies Record<BotState, [string, PaletteRole, string, PaletteRole]>;

/** Always one existing divider row; never competes with the editor, toast or safety badge. */
export function drawBotDivider(screen: Pick<Screen, 'write' | 'horizontalLine'>, y: number, state: BotState, yourTurn = false, frame = 0): void {
  const [eyes, eyeRole, label, role] = BADGES[yourTurn ? 'ready' : state];
  screen.horizontalLine(y, '─', palette.separator);
  const face = !yourTurn && frame >= 4
    ? state === 'thinking' ? '[· ▮]' : state === 'coding' ? '[> ]' : eyes
    : eyes;
  screen.write(1, y, ` ${face.padEnd(5)} `, palette[eyeRole]);
  screen.write(8, y, 'Deep Bot', palette.providerName + style.bold);
  screen.write(16, y, ` · ${yourTurn ? 'Your turn' : label} `, yourTurn ? palette.attention : palette[role]);
}
