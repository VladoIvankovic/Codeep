/**
 * Shared UI constants for the renderer.
 *
 * Centralised so the colour palette, spinner animation, and ASCII logo
 * have a single home — both `App.ts` and any extracted component can
 * import them without re-declaring (which would let the palette drift
 * between files).
 */

/**
 * Brand red — used for the logo, the agent-panel title, and accents — and
 * its bright variant for selected rows and modal titles.
 *
 * They live in ../palette now, which can swap them for an Omarchy theme's
 * accent while Codeep runs; re-exported here because a hundred-odd call
 * sites already import them from this module. A re-export is a live binding,
 * so each read sees the current colour, not the one at import time.
 */
export { PRIMARY_COLOR, PRIMARY_BRIGHT } from '../palette';

import { palette, type PaletteRole } from '../palette';
import { WORDMARK_LINES } from './wordmark';

/** Spinner frames for the agent progress panel (8-step rotation). */
export const SPINNER_FRAMES = ['▖', '▘', '▝', '▗', '▌', '▀', '▐', '▄'];

/** The tile each spinner frame is painted in: red, amber, teal, amber, twice over a turn. */
const SPINNER_TILES: readonly PaletteRole[] = ['primary', 'primary', 'tileAmber', 'tileAmber', 'tileTeal', 'tileTeal', 'tileAmber', 'tileAmber'];

/**
 * The colour escape of spinner frame `frame`, read from the palette now so an
 * Omarchy theme recolours it. The glyph stays one column wide: callers measure
 * the title they put it in.
 */
export function spinnerTileStyle(frame: number): string {
  const n = SPINNER_TILES.length;
  return palette[SPINNER_TILES[((frame % n) + n) % n]];
}

/** The CODEEP wordmark, one string per terminal line (5×7 pixel letters in half blocks, see wordmark.ts). */
export const LOGO_LINES: readonly string[] = WORDMARK_LINES;

/** Logo height in terminal lines (LOGO_LINES.length). */
export const LOGO_HEIGHT = LOGO_LINES.length;
