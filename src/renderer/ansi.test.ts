import { describe, it, expect } from 'vitest';
import tty from 'node:tty';
import {
  styled,
  stripAnsi,
  stringWidth,
  charWidth,
  visibleLength,
  truncate,
  wordWrap,
  gradientText,
  style,
  fg,
  bg,
  terminalStyle,
  terminalColorDepth,
} from './ansi';

// These pure helpers underpin every bit of TUI layout — width math, wrapping,
// truncation. A subtle bug here misaligns the whole renderer, so pin the
// behaviour down.

describe('charWidth', () => {
  it('counts ASCII as one column', () => {
    expect(charWidth('a')).toBe(1);
    expect(charWidth(' ')).toBe(1);
  });

  it('counts CJK and emoji as two columns', () => {
    expect(charWidth('中')).toBe(2);   // CJK ideograph
    expect(charWidth('あ')).toBe(2);   // hiragana
    expect(charWidth('😀')).toBe(2);   // emoji (astral plane)
  });

  it('counts control characters as zero', () => {
    expect(charWidth('\x00')).toBe(0);
    expect(charWidth('\x1b')).toBe(0);
  });
});

describe('stringWidth', () => {
  it('sums display columns, wide chars included', () => {
    expect(stringWidth('hello')).toBe(5);
    expect(stringWidth('中文')).toBe(4);
    expect(stringWidth('a中')).toBe(3);
    expect(stringWidth('')).toBe(0);
  });
});

describe('terminalStyle', () => {
  it('quantizes to named colours or the xterm cube without changing text or emphasis', () => {
    const ink = fg.rgb(240, 42, 48) + bg.rgb(24, 24, 27) + style.bold + '>';
    expect(terminalStyle(24)(ink)).toBe(ink);
    expect(terminalStyle(8)(ink)).toMatch(/^\x1b\[38;5;\d+m\x1b\[48;5;\d+m\x1b\[1m>$/);
    expect(terminalStyle(4)(ink)).toBe(fg.brightRed + bg.black + style.bold + '>');
    expect(terminalStyle(1)(ink)).toBe(style.bold + '>');
  });

  it('also handles indexed colours and the terminal’s own colours', () => {
    const ink = bg.color256(196) + fg.black + ' YOLO ';
    expect(terminalStyle(8)(ink)).toBe(ink);
    expect(terminalStyle(4)(ink)).toBe('\x1b[101m' + fg.black + ' YOLO ');
    expect(terminalStyle(1)(ink)).toBe(' YOLO ');
  });
});

describe('stripAnsi', () => {
  it('removes SGR escape sequences, keeps the text', () => {
    expect(stripAnsi(fg.red + 'x' + style.reset)).toBe('x');
    expect(stripAnsi(style.bold + fg.green + 'hi' + style.reset)).toBe('hi');
  });

  it('leaves plain text untouched', () => {
    expect(stripAnsi('plain')).toBe('plain');
  });
});

describe('visibleLength', () => {
  it('measures display width ignoring ANSI codes', () => {
    expect(visibleLength(fg.green + '中' + style.reset)).toBe(2);
    expect(visibleLength(fg.red + 'abc' + style.reset)).toBe(3);
  });
});

describe('styled', () => {
  it('wraps text in the given codes and a reset', () => {
    expect(styled('x', fg.red)).toBe(fg.red + 'x' + style.reset);
    expect(styled('x', style.bold, fg.red)).toBe(style.bold + fg.red + 'x' + style.reset);
  });

  it('returns the text unchanged when no styles are given', () => {
    expect(styled('x')).toBe('x');
  });
});

describe('truncate', () => {
  it('returns the string unchanged when it already fits', () => {
    expect(truncate('short', 10)).toBe('short');
  });

  it('truncates to the target width including the suffix', () => {
    const out = truncate('hello world', 8);
    expect(stripAnsi(out)).toBe('hello...');
    expect(visibleLength(out)).toBe(8);
  });

  it('never exceeds the requested width', () => {
    expect(visibleLength(truncate('a'.repeat(20), 10))).toBe(10);
  });
});

describe('wordWrap', () => {
  it('keeps a short string on one line', () => {
    expect(wordWrap('hello', 10)).toEqual(['hello']);
  });

  it('wraps long input across lines without losing or reordering words', () => {
    const lines = wordWrap('hello world foo bar', 11);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe('hello world foo bar');
  });

  it('returns an empty array for an empty string', () => {
    expect(wordWrap('', 10)).toEqual([]);
  });
});

describe('gradientText', () => {
  it('returns the text unchanged with no colour stops', () => {
    expect(gradientText('x', [])).toBe('x');
  });

  it('only adds colour — the underlying text is preserved', () => {
    expect(stripAnsi(gradientText('abc', [[255, 0, 0], [0, 0, 255]]))).toBe('abc');
  });
});

describe('terminalColorDepth', () => {
  // Node's own answer, from a real WriteStream, for the environment each case gives.
  const node = { getColorDepth: (env?: NodeJS.ProcessEnv) => tty.WriteStream.prototype.getColorDepth.call({}, env) };
  const appleTerminal = { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal', TERM_PROGRAM_VERSION: '488.9' };
  const tahoe = '25.0.0';
  const depth = (env: NodeJS.ProcessEnv, darwin = tahoe) => terminalColorDepth(node, env, 24, darwin);

  it('gives Terminal on macOS 26+ 24 bits when it exports COLORTERM=truecolor, where Node says 8', () => {
    const env = { ...appleTerminal, COLORTERM: 'truecolor' };
    expect(node.getColorDepth(env)).toBe(8);
    expect(depth(env)).toBe(24);
    expect(depth(env, '27.2.0')).toBe(24);
    expect(depth({ ...appleTerminal, COLORTERM: '24bit' })).toBe(24);
  });

  it('keeps 256 colours for a Terminal before macOS 26, even with COLORTERM from a dotfile', () => {
    const env = { ...appleTerminal, COLORTERM: 'truecolor' };
    expect(depth(env, '24.6.0')).toBe(8);
    expect(depth(env, '')).toBe(8);
    expect(depth(appleTerminal)).toBe(8);
  });

  it('never overrides NO_COLOR, a dumb terminal or an explicit FORCE_COLOR', () => {
    expect(depth({ ...appleTerminal, COLORTERM: 'truecolor', NO_COLOR: '1' })).toBe(1);
    expect(depth({ TERM: 'dumb', COLORTERM: 'truecolor' })).toBe(1);
    expect(depth({ ...appleTerminal, COLORTERM: 'truecolor', FORCE_COLOR: '2' })).toBe(8);
  });

  it('leaves other terminals to Node and falls back when the stream cannot tell', () => {
    expect(depth({ TERM: 'xterm-256color', COLORTERM: 'truecolor' })).toBe(node.getColorDepth({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }));
    expect(depth({ TERM: 'xterm-256color' })).toBe(8);
    expect(terminalColorDepth({}, {}, 24, tahoe)).toBe(24);
    expect(terminalColorDepth({}, {}, 4, tahoe)).toBe(4);
  });
});
