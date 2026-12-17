/**
 * ANSI escape codes for terminal control
 * Low-level building blocks for custom renderer
 */

import { release } from 'node:os';

// Cursor control
export const cursor = {
  hide: '\x1b[?25l',
  show: '\x1b[?25h',
  home: '\x1b[H',
  
  // Move cursor to position (1-indexed)
  to: (row: number, col: number) => `\x1b[${row};${col}H`,
  
  // Move cursor relative
  up: (n = 1) => `\x1b[${n}A`,
  down: (n = 1) => `\x1b[${n}B`,
  right: (n = 1) => `\x1b[${n}C`,
  left: (n = 1) => `\x1b[${n}D`,
  
  // Save/restore position
  save: '\x1b[s',
  restore: '\x1b[u',
  
  // Get position (requires reading response)
  getPosition: '\x1b[6n',
};

// Screen control
export const screen = {
  clear: '\x1b[2J',
  clearLine: '\x1b[2K',
  clearToEnd: '\x1b[J',
  clearToLineEnd: '\x1b[K',
  
  // Scroll region
  setScrollRegion: (top: number, bottom: number) => `\x1b[${top};${bottom}r`,
  resetScrollRegion: '\x1b[r',
  
  // Alternative screen buffer (like vim uses)
  enterAltBuffer: '\x1b[?1049h',
  exitAltBuffer: '\x1b[?1049l',
};

// Colors - basic 16 colors
export const fg = {
  black: '\x1b[30m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  
  // Bright variants
  brightRed: '\x1b[91m',
  brightGreen: '\x1b[92m',
  brightYellow: '\x1b[93m',
  brightBlue: '\x1b[94m',
  brightMagenta: '\x1b[95m',
  brightCyan: '\x1b[96m',
  brightWhite: '\x1b[97m',
  
  // 256 color
  color256: (n: number) => `\x1b[38;5;${n}m`,
  
  // RGB
  rgb: (r: number, g: number, b: number) => `\x1b[38;2;${r};${g};${b}m`,
};

export const bg = {
  black: '\x1b[40m',
  red: '\x1b[41m',
  green: '\x1b[42m',
  yellow: '\x1b[43m',
  blue: '\x1b[44m',
  magenta: '\x1b[45m',
  cyan: '\x1b[46m',
  white: '\x1b[47m',
  gray: '\x1b[100m',
  
  // 256 color
  color256: (n: number) => `\x1b[48;5;${n}m`,
  
  // RGB
  rgb: (r: number, g: number, b: number) => `\x1b[48;2;${r};${g};${b}m`,
};

// xterm's colour cube and grey ramp are fixed; the first sixteen entries
// approximate the named colours (their actual appearance belongs to the terminal).
const levels = [0, 95, 135, 175, 215, 255];
const xterm = [
  [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0], [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
  [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
  ...levels.flatMap(r => levels.flatMap(g => levels.map(b => [r, g, b]))),
  ...Array.from({ length: 24 }, (_, i) => Array(3).fill(8 + i * 10) as number[]),
];

/**
 * How many colours the terminal on `stream` shows, as Node's getColorDepth() counts them
 * (1, 4, 8 or 24), with one correction for Apple's Terminal. Node answers 8 for
 * TERM_PROGRAM=Apple_Terminal before it looks at COLORTERM, which was right until macOS 26:
 * Terminal there draws 24-bit colour and exports COLORTERM=truecolor. At 8 every brand colour
 * was squeezed into the xterm cube (the red tile came out pink). So Terminal on Darwin 25
 * (macOS 26) or later that says COLORTERM=truecolor (or 24bit) gets 24. An older Terminal keeps
 * 8 even with COLORTERM in a dotfile, because it cannot show arbitrary RGB. NO_COLOR, a dumb
 * TERM and an explicit FORCE_COLOR keep Node's answer.
 */
export function terminalColorDepth(
  stream: { getColorDepth?: (env?: NodeJS.ProcessEnv) => number },
  env: NodeJS.ProcessEnv = process.env,
  fallback = 24,
  darwinRelease = process.platform === 'darwin' ? release() : '',
): number {
  const depth = stream.getColorDepth?.(env) ?? fallback;
  if (depth !== 8 || env.FORCE_COLOR !== undefined || env.TERM_PROGRAM !== 'Apple_Terminal') return depth;
  const colorterm = env.COLORTERM?.toLowerCase();
  const darwin = Number.parseInt(darwinRelease, 10);
  return (colorterm === 'truecolor' || colorterm === '24bit') && darwin >= 25 ? 24 : depth;
}

/** Adapt colour escapes only at output, leaving palette roles and cell measurements intact. */
export function terminalStyle(depth: number): (s: string) => string {
  if (depth >= 24) return s => s;
  const cache = new Map<string, string>();
  const convert = (escape: string, layer: string, rgb: string, indexed: string) => {
    if (depth <= 1) return '';
    if (depth >= 8 && indexed) return escape;
    const cached = cache.get(escape);
    if (cached !== undefined) return cached;
    const color = rgb ? rgb.split(';').map(Number) : xterm[Number(indexed)];
    if (!color) return '';
    let best = 0, distance = Infinity;
    for (let i = depth >= 8 ? 16 : 0; i < (depth >= 8 ? 256 : 16); i++) {
      const [r, g, b] = xterm[i];
      const d = (r - color[0]) ** 2 + (g - color[1]) ** 2 + (b - color[2]) ** 2;
      if (d < distance) { distance = d; best = i; }
    }
    const sgr = depth >= 8 ? `${layer};5;${best}` : (layer === '48' ? 40 : 30) + (best >= 8 ? 60 : 0) + best % 8;
    const result = `\x1b[${sgr}m`;
    if (cache.size >= 512) cache.clear();
    cache.set(escape, result);
    return result;
  };
  return s => {
    const limited = s.replace(/\x1b\[(38|48);(?:2;(\d+;\d+;\d+)|5;(\d+))m/g, convert);
    return depth <= 1 ? limited.replace(/\x1b\[(?:[34][0-9]|9[0-7]|10[0-7])m/g, '') : limited;
  };
}

// Text styles
export const style = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  blink: '\x1b[5m',
  inverse: '\x1b[7m',
  hidden: '\x1b[8m',
  strikethrough: '\x1b[9m',
  
  // Reset specific
  resetBold: '\x1b[22m',
  resetDim: '\x1b[22m',
  resetItalic: '\x1b[23m',
  resetUnderline: '\x1b[24m',
  resetBlink: '\x1b[25m',
  resetInverse: '\x1b[27m',
  resetHidden: '\x1b[28m',
  resetStrikethrough: '\x1b[29m',
};

/**
 * Helper to create styled text
 */
export function styled(text: string, ...styles: string[]): string {
  if (styles.length === 0) return text;
  return styles.join('') + text + style.reset;
}

/**
 * Interpolate between two RGB colors at position t (0..1)
 */
function lerpColor(
  from: [number, number, number],
  to: [number, number, number],
  t: number
): [number, number, number] {
  return [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
  ];
}

/**
 * Render text with a horizontal RGB gradient across multiple color stops.
 * Each character gets its own fg.rgb() code.
 * Stops: array of [r,g,b] colors distributed evenly across the text.
 */
export function gradientText(
  text: string,
  stops: Array<[number, number, number]>
): string {
  if (stops.length === 0) return text;
  if (stops.length === 1) return fg.rgb(...stops[0]) + text + style.reset;

  const chars = [...text]; // handle multi-byte / emoji
  const len = chars.length;
  if (len === 0) return text;

  let result = '';
  for (let i = 0; i < len; i++) {
    const t = len === 1 ? 0 : i / (len - 1);
    // Which segment between stops?
    const seg = Math.min(Math.floor(t * (stops.length - 1)), stops.length - 2);
    const segT = t * (stops.length - 1) - seg;
    const [r, g, b] = lerpColor(stops[seg], stops[seg + 1], segT);
    result += fg.rgb(r, g, b) + chars[i];
  }
  return result + style.reset;
}

/**
 * Render a full-width separator line with a gradient.
 * Uses the given char (default '─') repeated across width.
 */
export function gradientLine(
  width: number,
  stops: Array<[number, number, number]>,
  char = '─'
): string {
  return gradientText(char.repeat(width), stops);
}

/**
 * Get terminal display width of a single character
 * CJK, fullwidth, and emoji characters take 2 columns
 */
export function charWidth(char: string): number {
  const code = char.codePointAt(0);
  if (code === undefined) return 0;

  // Control characters
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;

  // CJK Unified Ideographs
  if (code >= 0x4e00 && code <= 0x9fff) return 2;
  // CJK Unified Ideographs Extension A
  if (code >= 0x3400 && code <= 0x4dbf) return 2;
  // CJK Unified Ideographs Extension B
  if (code >= 0x20000 && code <= 0x2a6df) return 2;
  // CJK Compatibility Ideographs
  if (code >= 0xf900 && code <= 0xfaff) return 2;
  // CJK Radicals / Kangxi Radicals
  if (code >= 0x2e80 && code <= 0x2fdf) return 2;
  // CJK Strokes / Enclosed CJK
  if (code >= 0x31c0 && code <= 0x33ff) return 2;
  // CJK Symbols and Punctuation
  if (code >= 0x3000 && code <= 0x303f) return 2;
  // Hiragana, Katakana
  if (code >= 0x3040 && code <= 0x30ff) return 2;
  // Katakana Phonetic Extensions
  if (code >= 0x31f0 && code <= 0x31ff) return 2;
  // Hangul Jamo
  if (code >= 0x1100 && code <= 0x11ff) return 2;
  // Hangul Syllables
  if (code >= 0xac00 && code <= 0xd7af) return 2;
  // Hangul Jamo Extended-A/B
  if (code >= 0xa960 && code <= 0xa97f) return 2;
  if (code >= 0xd7b0 && code <= 0xd7ff) return 2;
  // Fullwidth Forms
  if (code >= 0xff01 && code <= 0xff60) return 2;
  if (code >= 0xffe0 && code <= 0xffe6) return 2;
  // Bopomofo
  if (code >= 0x3100 && code <= 0x312f) return 2;
  // Emoji ranges (common)
  if (code >= 0x1f300 && code <= 0x1f9ff) return 2;
  if (code >= 0x1fa00 && code <= 0x1fa6f) return 2;
  if (code >= 0x1fa70 && code <= 0x1faff) return 2;
  if (code >= 0x2600 && code <= 0x27bf) return 2;

  return 1;
}

/**
 * Get terminal display width of a string (excluding ANSI codes)
 */
export function stringWidth(str: string): number {
  let width = 0;
  for (const char of str) {
    width += charWidth(char);
  }
  return width;
}

/**
 * Strip ANSI codes from string (for length calculation)
 */
export function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Get visible length of string (excluding ANSI codes)
 */
export function visibleLength(str: string): number {
  return stringWidth(stripAnsi(str));
}

/**
 * Truncate string to visible length, preserving ANSI codes
 */
export function truncate(str: string, maxLength: number, suffix = '...'): string {
  const visible = stripAnsi(str);
  if (stringWidth(visible) <= maxLength) return str;
  
  // Simple truncation - may cut ANSI codes
  // For proper handling, we'd need to parse ANSI sequences
  let visibleCount = 0;
  let result = '';
  let inEscape = false;
  
  for (const char of str) {
    if (char === '\x1b') {
      inEscape = true;
      result += char;
    } else if (inEscape) {
      result += char;
      if (char.match(/[a-zA-Z]/)) {
        inEscape = false;
      }
    } else {
      const w = charWidth(char);
      if (visibleCount + w > maxLength - suffix.length) break;
      result += char;
      visibleCount += w;
    }
  }
  
  return result + style.reset + suffix;
}

/**
 * Wrap text to fit width, respecting ANSI codes
 */
export function wordWrap(str: string, width: number): string[] {
  const lines: string[] = [];
  const words = str.split(' ');
  let currentLine = '';
  let currentLength = 0;
  
  for (const word of words) {
    const wordLength = visibleLength(word);
    
    if (currentLength + wordLength + 1 > width && currentLine) {
      lines.push(currentLine);
      currentLine = word;
      currentLength = wordLength;
    } else {
      currentLine += (currentLine ? ' ' : '') + word;
      currentLength += wordLength + (currentLine ? 1 : 0);
    }
  }
  
  if (currentLine) {
    lines.push(currentLine);
  }
  
  return lines;
}

/** `text` in at most `room` cells: whole when it fits, else its start, an ellipsis (one cell) and the longest end that fits; the end gets two thirds of the room. */
export function elideMiddle(text: string, room: number): string {
  if (stringWidth(text) <= room) return text;
  if (room <= 1) return '\u2026';
  const chars = Array.from(text);
  const headRoom = Math.floor((room - 1) / 3);
  let head = '';
  let used = 0;
  for (const ch of chars) {
    if (used + charWidth(ch) > headRoom) break;
    head += ch;
    used += charWidth(ch);
  }
  let tail = '';
  let tailUsed = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const w = charWidth(chars[i]);
    if (used + 1 + tailUsed + w > room) break;
    tail = chars[i] + tail;
    tailUsed += w;
  }
  return `${head}\u2026${tail}`;
}
