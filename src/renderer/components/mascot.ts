/**
 * The Codeep mascot, for the terminal.
 *
 * The face from `Codeep Maskot V4.svg`: the logo's four corner L-shapes are the
 * body, its four rotated clusters are the eyes and hands, and five tiles are the
 * mouth. The SVG draws 120-unit tiles on a 60-unit grid, so the whole face is a
 * 28 × 18 pixel grid, and with half blocks (`▀ ▄ █`: one terminal cell holds two
 * pixels stacked vertically) it is exactly 28 columns × 9 lines.
 *
 * Every cell carries tiles, not colours: `R` red, `Y` amber, `T` teal. They are
 * resolved against the palette when the mascot is DRAWN (drawMascot), so an
 * Omarchy theme recolours it. A cell is `▀` with the top tile as the foreground
 * and the bottom tile as the background when the two differ.
 *
 * The eyes are the only part the frames change: they glance one pixel left or
 * right, and a blink squashes them to their two middle pixel rows. That is what
 * lets the intro make the mascot look around and blink while the wordmark
 * decrypts.
 *
 * Every line is exactly MASCOT_WIDTH cells, and all glyphs are single-width BMP
 * characters, so a line's `.length` is its display width.
 */
import { bg } from '../ansi';
import { getPalette, palette, type PaletteRole } from '../palette';
import type { Screen } from '../Screen';
import { LOGO_LINES } from './uiConstants';

export type Tile = 'R' | 'Y' | 'T';

/** One terminal cell: a half-block glyph and the tiles behind its two halves. */
export interface MascotCell {
  ch: ' ' | '▀' | '▄' | '█';
  /** The tile painted in the glyph's foreground, or null for a blank. */
  fg: Tile | null;
  /** The tile painted behind it, or null for the terminal's own background. */
  bg: Tile | null;
}

/** One terminal line of the mascot. */
export type MascotLine = readonly MascotCell[];
export type MascotFrame = readonly MascotLine[];

export const MASCOT_WIDTH = 28;
export const MASCOT_HEIGHT = 9;

/** Columns between the mascot and the wordmark when drawn side by side. */
export const MASCOT_GAP = 3;

/** The palette role each tile is painted with. */
export const TILE_ROLE: Readonly<Record<Tile, PaletteRole>> = { R: 'primary', Y: 'tileAmber', T: 'tileTeal' };

// ── Geometry, read from "Codeep Maskot V4.svg" (tile, x, y in SVG units) ───────

type Placed = readonly [Tile, number, number];

const BODY: readonly Placed[] = [
  // up right
  ['R', 1320, 0], ['Y', 1320, 120], ['Y', 1200, 0], ['T', 1080, 0], ['T', 1320, 240],
  // down right
  ['R', 1320, 960], ['Y', 1200, 960], ['Y', 1320, 840], ['T', 1320, 720], ['T', 1080, 960],
  // up left
  ['R', 240, 0], ['Y', 360, 0], ['Y', 240, 120], ['T', 240, 240], ['T', 480, 0],
  // down left
  ['R', 240, 960], ['Y', 240, 840], ['Y', 360, 960], ['T', 480, 960], ['T', 240, 720],
];
const MOUTH: readonly Placed[] = [['T', 540, 720], ['Y', 660, 720], ['R', 780, 720], ['Y', 900, 720], ['T', 1020, 720]];
const LEFT_HAND: readonly Placed[] = [['R', 120, 420], ['Y', 120, 540], ['Y', 0, 420], ['T', 0, 540]];
const RIGHT_HAND: readonly Placed[] = [['R', 1440, 420], ['Y', 1440, 540], ['Y', 1560, 420], ['T', 1560, 540]];
const LEFT_EYE: readonly Placed[] = [['R', 600, 240], ['Y', 600, 360], ['Y', 480, 240], ['T', 480, 360]];
const RIGHT_EYE: readonly Placed[] = [['R', 960, 240], ['Y', 960, 360], ['Y', 1080, 240], ['T', 1080, 360]];

/** One SVG grid step (60 units) is one pixel. A tile is 2 × 2 pixels. */
const UNIT = 60;
const PIXEL_COLS = MASCOT_WIDTH;
const PIXEL_ROWS = MASCOT_HEIGHT * 2;
/** Pixel row of the top of the eyes, and how many rows an eye is tall. */
const EYE_TOP = 240 / UNIT;
const EYE_ROWS = 4;

type Pixels = (Tile | null)[][];

/**
 * Paint `tiles` into `pixels`, `dx` pixels to the right, keeping only the rows
 * `keepRow` accepts. Painting over a pixel that is already set is a bug in the
 * geometry above and throws when the module loads.
 */
function paint(pixels: Pixels, tiles: readonly Placed[], dx = 0, keepRow: (row: number) => boolean = () => true): void {
  for (const [tile, x, y] of tiles) {
    for (let py = 0; py < 2; py++) {
      for (let px = 0; px < 2; px++) {
        const row = y / UNIT + py;
        const col = x / UNIT + px + dx;
        if (!keepRow(row)) continue;
        if (col < 0 || col >= PIXEL_COLS || row < 0 || row >= PIXEL_ROWS) throw new Error(`mascot pixel out of range: ${col},${row}`);
        if (pixels[row][col] !== null) throw new Error(`mascot pixel painted twice: ${col},${row}`);
        pixels[row][col] = tile;
      }
    }
  }
}

function cellOf(top: Tile | null, bottom: Tile | null): MascotCell {
  if (!top && !bottom) return { ch: ' ', fg: null, bg: null };
  if (top === bottom) return { ch: '█', fg: top, bg: null };
  if (!bottom) return { ch: '▀', fg: top, bg: null };
  if (!top) return { ch: '▄', fg: bottom, bg: null };
  return { ch: '▀', fg: top, bg: bottom };
}

function buildFrame(eyeDx: number, blink: boolean): MascotFrame {
  const pixels: Pixels = Array.from({ length: PIXEL_ROWS }, () => Array<Tile | null>(PIXEL_COLS).fill(null));
  paint(pixels, BODY);
  paint(pixels, MOUTH);
  paint(pixels, LEFT_HAND);
  paint(pixels, RIGHT_HAND);
  // A blink keeps the two middle pixel rows of each eye.
  const eyeRow = (row: number): boolean => !blink || (row > EYE_TOP && row < EYE_TOP + EYE_ROWS - 1);
  paint(pixels, LEFT_EYE, eyeDx, eyeRow);
  paint(pixels, RIGHT_EYE, eyeDx, eyeRow);
  const lines: MascotLine[] = [];
  for (let line = 0; line < MASCOT_HEIGHT; line++) {
    lines.push(Array.from({ length: PIXEL_COLS }, (_, col) => cellOf(pixels[line * 2][col], pixels[line * 2 + 1][col])));
  }
  return lines;
}

/** Mascot frames, one array of cells per terminal line. */
export const MASCOT_FRAMES = {
  idle: buildFrame(0, false),
  lookLeft: buildFrame(-1, false),
  lookRight: buildFrame(1, false),
  blink: buildFrame(0, true),
} as const;

/** A frame as plain glyphs, one string per line: for tests, logs and a terminal without colour. */
export function mascotText(frame: MascotFrame): string[] {
  return frame.map(line => line.map(cell => cell.ch).join(''));
}

/**
 * Draw `frame` with its top-left cell at (x, y), in the palette's colours as
 * they are NOW. Blank cells are left alone, so whatever is behind the mascot
 * shows through.
 */
export function drawMascot(screen: Pick<Screen, 'write'>, x: number, y: number, frame: MascotFrame): void {
  const colours = getPalette();
  const fgOf = (tile: Tile): string => palette[TILE_ROLE[tile]];
  const bgOf = (tile: Tile): string => bg.rgb(...colours[TILE_ROLE[tile]]);
  for (let row = 0; row < frame.length; row++) {
    const line = frame[row];
    for (let col = 0; col < line.length; col++) {
      const cell = line[col];
      if (cell.ch === ' ') continue;
      screen.write(x + col, y + row, cell.ch, fgOf(cell.fg!) + (cell.bg ? bgOf(cell.bg) : ''));
    }
  }
}

/** A row of 2-column tiles in the brand colours, red amber teal amber, `width` columns wide. */
export function drawTileStrip(screen: Pick<Screen, 'write'>, x: number, y: number, width: number): void {
  const order: Tile[] = ['R', 'Y', 'T', 'Y'];
  for (let col = 0; col < width; col++) {
    screen.write(x + col, y, '█', palette[TILE_ROLE[order[Math.floor(col / 2) % order.length]]]);
  }
}

/**
 * Horizontal placement of the wordmark, with the mascot to its left when it
 * fits. Shared by the intro and the static logo so both lay out the same way.
 */
export interface LogoLayout {
  /** Column of the mascot, or null when the terminal is too narrow for it. */
  mascotX: number | null;
  /** Column of the CODEEP wordmark. */
  logoX: number;
  /** Line of the wordmark below the top of the block (centred on the mascot's
   *  height beside it, so the tile strip fits under it; 0 without it). */
  logoDy: number;
  /** Height of the whole block in lines. */
  height: number;
}

/**
 * Lay out the mascot + wordmark pair centred as one unit in `width` columns.
 *
 * Below `mascot + gap + wordmark + 4` columns the mascot is dropped and the
 * wordmark is centred on its own, exactly as before the mascot existed.
 */
export function layoutLogoWithMascot(width: number): LogoLayout {
  const logoWidth = LOGO_LINES[0].length;
  const pairWidth = MASCOT_WIDTH + MASCOT_GAP + logoWidth;
  if (width < pairWidth + 4) {
    return { mascotX: null, logoX: Math.max(0, Math.floor((width - logoWidth) / 2)), logoDy: 0, height: LOGO_LINES.length };
  }
  const mascotX = Math.floor((width - pairWidth) / 2);
  return { mascotX, logoX: mascotX + MASCOT_WIDTH + MASCOT_GAP, logoDy: Math.floor((MASCOT_HEIGHT - LOGO_LINES.length) / 2), height: MASCOT_HEIGHT };
}

/** Each glance holds 1/GLANCE_STEPS of the decrypt phase: 250 ms of the App's 1.5 s. */
const GLANCE_STEPS = 6;
/** How long the closing blink lasts. */
const BLINK_MS = 150;
const GLANCES = [MASCOT_FRAMES.idle, MASCOT_FRAMES.lookLeft, MASCOT_FRAMES.idle, MASCOT_FRAMES.lookRight];

/**
 * Mascot frame at `elapsedMs` into the intro's decrypt phase: eyes step
 * centre → left → centre → right, hold centre, then one blink in the last
 * BLINK_MS as the wordmark finishes decrypting. Idle outside the phase.
 *
 * Steps scale with `decryptMs`, so a shorter decrypt still gets its centre
 * hold before the blink instead of cutting the right glance short.
 */
export function introMascotFrame(elapsedMs: number, decryptMs: number): MascotFrame {
  if (elapsedMs < 0 || elapsedMs >= decryptMs) return MASCOT_FRAMES.idle;
  if (elapsedMs >= decryptMs - BLINK_MS) return MASCOT_FRAMES.blink;
  return GLANCES[Math.floor((elapsedMs * GLANCE_STEPS) / decryptMs)] ?? MASCOT_FRAMES.idle;
}
