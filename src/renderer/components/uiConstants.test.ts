import { afterEach, describe, it, expect } from 'vitest';
import {
  PRIMARY_COLOR,
  SPINNER_FRAMES,
  spinnerTileStyle,
  LOGO_LINES,
  LOGO_HEIGHT,
} from './uiConstants';
import { palette, resetPalette, setPalette } from '../palette';

afterEach(() => { resetPalette(); });

describe('uiConstants', () => {
  it('PRIMARY_COLOR is a non-empty ANSI escape string', () => {
    expect(typeof PRIMARY_COLOR).toBe('string');
    expect(PRIMARY_COLOR.length).toBeGreaterThan(0);
    // ANSI escape sequences start with \x1b[.
    expect(PRIMARY_COLOR.startsWith('\x1b[')).toBe(true);
  });

  it('SPINNER_FRAMES has 8 distinct frames', () => {
    expect(SPINNER_FRAMES.length).toBe(8);
    expect(new Set(SPINNER_FRAMES).size).toBe(8);
  });

  it('every spinner frame is a single character', () => {
    for (const f of SPINNER_FRAMES) {
      expect(f.length).toBe(1);
    }
  });

  it('spinnerTileStyle walks red, amber, teal, amber twice over a turn of the spinner', () => {
    const order = [palette.primary, palette.tileAmber, palette.tileTeal, palette.tileAmber];
    expect(SPINNER_FRAMES.map((_, i) => spinnerTileStyle(i))).toEqual([...order, ...order].flatMap(c => [c, c]).slice(0, 8));
    expect(spinnerTileStyle(8)).toBe(spinnerTileStyle(0));
    expect(spinnerTileStyle(-1)).toBe(spinnerTileStyle(7));
  });

  it('spinnerTileStyle follows the palette', () => {
    setPalette({ tileAmber: [9, 8, 7] });
    expect(spinnerTileStyle(2)).toBe('\x1b[38;2;9;8;7m');
  });

  it('LOGO_LINES is the 4-line pixel wordmark', () => {
    expect(LOGO_LINES).toHaveLength(4);
  });

  it('LOGO_HEIGHT equals LOGO_LINES.length', () => {
    expect(LOGO_HEIGHT).toBe(LOGO_LINES.length);
  });

  it('every logo line is a non-empty string', () => {
    for (const line of LOGO_LINES) {
      expect(typeof line).toBe('string');
      expect(line.length).toBeGreaterThan(0);
    }
  });
});
