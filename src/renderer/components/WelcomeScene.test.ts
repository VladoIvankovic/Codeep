import { describe, expect, it, vi } from 'vitest';
import { drawWelcomeScene, fitsScene, SCENE_ROWS, SCENE_WIDTH } from './WelcomeScene';

describe('welcome landscape', () => {
  it('reserves the full text column, including wide characters but excluding ANSI styles', () => {
    const lines = [{ text: '\x1b[1m' + '界'.repeat(25) + '\x1b[0m' }];
    expect(fitsScene(99, 12, 24, lines)).toBe(true);
    expect(fitsScene(98, 12, 24, lines)).toBe(false);
    expect(fitsScene(100, 20, 24, [{text: '  Project  /' + 'a'.repeat(60)}])).toBe(false);
  });

  it('falls back for narrow or short screens, notices and limited colours', () => {
    expect(fitsScene(80, 24, 24, [])).toBe(false);
    expect(fitsScene(120, 11, 24, [])).toBe(false);
    expect(fitsScene(120, 12, 24, Array(10).fill({text: 'notice'}))).toBe(false);
    expect(fitsScene(120, 24, 4, [])).toBe(false);
  });

  it('keeps both landscapes within bounds and changes the visor with bot state', () => {
    function paint(background: string, state: 'ready' | 'sleeping') {
      const write = vi.fn();
      drawWelcomeScene({write}, 5, 2, state, background);
      expect(write.mock.calls.length).toBeGreaterThan(200);
      expect(write.mock.calls.every(([x,y]) => x >= 5 && x < 5 + SCENE_WIDTH && y >= 2 && y < 2 + SCENE_ROWS)).toBe(true);
      return write.mock.calls;
    }
    const night = paint('0', 'ready');
    expect(night).not.toEqual(paint('15', 'ready'));
    expect(night).not.toEqual(paint('0', 'sleeping'));
  });

  it('paints a two-colour cell as a lower half on the upper colour, so line spacing leaves no seam', () => {
    const write = vi.fn();
    drawWelcomeScene({write}, 0, 0, 'ready', '0');
    const both = write.mock.calls.filter(([, , , ink]) => /\x1b\[48;2;/.test(ink));
    expect(both.length).toBeGreaterThan(100);
    expect(both.every(([, , glyph]) => glyph === '▄')).toBe(true);
    // The visor's eyes are amber in both cells they span: the upper amber half is a background.
    expect(both.some(([, , , ink]) => ink.endsWith('\x1b[48;2;255;178;15m'))).toBe(true);
  });
});
