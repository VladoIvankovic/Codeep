/**
 * The CODEEP wordmark, for the terminal: 5×7 pixel letters drawn with half
 * blocks (`▀ ▄ █`), one terminal cell holding two pixels stacked vertically.
 * With a one-pixel gap between letters it is 35 columns × 4 lines (the eighth
 * pixel row is empty, so the last line holds only the bottom row of the
 * letters).
 *
 * The pixels are the same unit as the logo's tiles, so the wordmark sits beside
 * the mascot (28 × 9) on the same grid. It is a single colour, the brand red;
 * the amber and teal tiles are carried by the mascot and the strip under it.
 */

/** 5×7 bitmaps, `#` = pixel. Only the letters the wordmark needs. */
const FONT: Readonly<Record<string, readonly string[]>> = {
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
};

const LETTER_WIDTH = 5;
const LETTER_HEIGHT = 7;

/** `text` as half-block lines. Throws on a letter the font does not have. */
export function pixelText(text: string): string[] {
  const letters = [...text].map(ch => {
    const bitmap = FONT[ch];
    if (!bitmap) throw new Error(`pixelText: no bitmap for ${JSON.stringify(ch)}`);
    return bitmap;
  });
  const width = letters.length * (LETTER_WIDTH + 1) - 1;
  // Pixel rows, padded to an even count so every line holds two.
  const rows = LETTER_HEIGHT + (LETTER_HEIGHT % 2);
  const pixel = (row: number, col: number): boolean => {
    const letter = letters[Math.floor(col / (LETTER_WIDTH + 1))];
    const inLetter = col % (LETTER_WIDTH + 1);
    return inLetter < LETTER_WIDTH && row < LETTER_HEIGHT && letter[row][inLetter] === '#';
  };
  const lines: string[] = [];
  for (let row = 0; row < rows; row += 2) {
    let line = '';
    for (let col = 0; col < width; col++) {
      const top = pixel(row, col);
      const bottom = pixel(row + 1, col);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines;
}

export const WORDMARK_LINES: readonly string[] = pixelText('CODEEP');
