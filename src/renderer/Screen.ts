/**
 * Screen buffer with diff-based rendering
 * Only writes changes to terminal - minimizes flickering
 */

import { cursor, screen, style, visibleLength, charWidth, terminalStyle, terminalColorDepth } from './ansi';

/** C0 and C1 control characters (escape sequences are parsed before this). */
function isControlChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < 0x20 || (code >= 0x7f && code < 0xa0);
}

export interface Cell {
  char: string;
  style: string;
}

export class Screen {
  private width: number;
  private height: number;
  private buffer: Cell[][];
  private rendered: Cell[][];
  private cursorX = 0;
  private cursorY = 0;
  private cursorVisible = true;
  private resizeCallback: (() => void) | null = null;
  private readonly resizeHandler: () => void;
  
  private readonly outputStyle: (value: string) => string;

  constructor(readonly colorDepth = terminalColorDepth(process.stdout)) {
    this.outputStyle = terminalStyle(colorDepth);
    this.width = process.stdout.columns || 80;
    this.height = process.stdout.rows || 24;
    this.buffer = this.createEmptyBuffer();
    this.rendered = this.createEmptyBuffer();
    
    // Keep the exact handler so cleanup can detach it. This matters for
    // embedders/tests that create more than one Screen in the same process.
    this.resizeHandler = () => {
      this.width = process.stdout.columns || 80;
      this.height = process.stdout.rows || 24;
      this.buffer = this.createEmptyBuffer();
      this.rendered = this.createEmptyBuffer();
      // Clear physical terminal so stale content doesn't bleed through
      process.stdout.write('\x1b[2J');
      if (this.resizeCallback) {
        this.resizeCallback();
      }
    };
    process.stdout.on('resize', this.resizeHandler);
  }
  
  /**
   * Register a callback to be called on terminal resize
   */
  onResize(callback: () => void): void {
    this.resizeCallback = callback;
  }
  
  private createEmptyBuffer(): Cell[][] {
    const buffer: Cell[][] = [];
    for (let y = 0; y < this.height; y++) {
      const row: Cell[] = [];
      for (let x = 0; x < this.width; x++) {
        row.push({ char: ' ', style: '' });
      }
      buffer.push(row);
    }
    return buffer;
  }
  
  /**
   * Get terminal dimensions
   */
  getSize(): { width: number; height: number } {
    return { width: Math.max(20, this.width), height: Math.max(4, this.height) };
  }
  
  /**
   * Clear the buffer
   */
  clear(): void {
    this.buffer = this.createEmptyBuffer();
  }
  
  /**
   * Write text at position
   */
  write(x: number, y: number, text: string, textStyle = ''): void {
    if (y < 0 || y >= this.height) return;
    
    let col = x;
    let inEscape = false;
    let currentStyle = textStyle;
    
    for (const char of text) {
      if (char === '\x1b') {
        inEscape = true;
        currentStyle += char;
      } else if (inEscape) {
        currentStyle += char;
        if (char.match(/[a-zA-Z]/)) {
          inEscape = false;
        }
      } else if (char === '\n') {
        // Newline - would need to handle multi-line writes
        break;
      } else if (isControlChar(char)) {
        // A control character draws nothing. Given a cell, it left whatever
        // glyph the terminal had there on screen (a \r in the input showed
        // the placeholder's "m" after the text), so it gets none.
        continue;
      } else {
        const w = charWidth(char);
        if (col >= 0 && col < this.width) {
          this.buffer[y][col] = { char, style: currentStyle };
          // Wide char: fill next cell with empty placeholder
          if (w === 2 && col + 1 < this.width) {
            this.buffer[y][col + 1] = { char: '', style: currentStyle };
          }
        }
        col += w;
      }
    }
  }
  
  /**
   * Write a line, clearing rest of line
   */
  writeLine(y: number, text: string, textStyle = ''): void {
    if (y < 0 || y >= this.height) return;
    
    // Clear the line first
    for (let x = 0; x < this.width; x++) {
      this.buffer[y][x] = { char: ' ', style: '' };
    }
    this.write(0, y, text, textStyle);
  }
  
  /**
   * Write raw line with pre-formatted ANSI codes (for syntax highlighted content)
   * This writes directly without parsing for styles since the text already contains ANSI escapes
   */
  writeRaw(y: number, text: string, prefixStyle = ''): void {
    if (y < 0 || y >= this.height) return;
    
    // Clear the line first
    for (let x = 0; x < this.width; x++) {
      this.buffer[y][x] = { char: ' ', style: '' };
    }
    
    // Parse text character by character, tracking ANSI escape sequences
    // Use index-based loop to handle ANSI sequences, but read full Unicode code points
    let col = 0;
    let i = 0;
    let currentStyle = prefixStyle;

    while (i < text.length && col < this.width) {
      // Check for ANSI escape sequence
      if (text[i] === '\x1b' && text[i + 1] === '[') {
        // Find end of escape sequence (ends with letter)
        let escEnd = i + 2;
        while (escEnd < text.length && !text[escEnd].match(/[a-zA-Z]/)) {
          escEnd++;
        }
        if (escEnd < text.length) {
          const escSeq = text.slice(i, escEnd + 1);
          // Reset code clears accumulated style back to prefix
          if (escSeq === '\x1b[0m' || escSeq === '\x1b[m') {
            currentStyle = prefixStyle;
          } else {
            currentStyle += escSeq;
          }
          i = escEnd + 1;
        } else {
          i++;
        }
      } else {
        // Read full Unicode code point (handles surrogate pairs for emoji)
        const codePoint = text.codePointAt(i) ?? text.charCodeAt(i);
        const char = String.fromCodePoint(codePoint);
        const charLen = char.length; // surrogate pair = 2, BMP char = 1
        const w = charWidth(char);
        if (col < this.width) {
          this.buffer[y][col] = { char, style: currentStyle };
          // Wide char: fill next cell with empty placeholder
          if (w === 2 && col + 1 < this.width) {
            this.buffer[y][col + 1] = { char: '', style: currentStyle };
          }
        }
        col += w;
        i += charLen;
      }
    }
  }
  
  /**
   * Write multiple lines starting at y
   */
  writeLines(startY: number, lines: string[], textStyle = ''): number {
    let y = startY;
    for (const line of lines) {
      if (y >= this.height) break;
      this.writeLine(y, line, textStyle);
      y++;
    }
    return y; // Return next available line
  }
  
  /**
   * Write text with word wrapping
   */
  writeWrapped(x: number, y: number, text: string, maxWidth: number, textStyle = ''): number {
    const words = text.split(' ');
    let line = '';
    let lineLength = 0;
    let currentY = y;
    
    for (const word of words) {
      const wordLength = visibleLength(word);
      
      if (lineLength + wordLength + 1 > maxWidth && line) {
        this.write(x, currentY, line, textStyle);
        currentY++;
        if (currentY >= this.height) break;
        line = word;
        lineLength = wordLength;
      } else {
        if (line) {
          line += ' ' + word;
          lineLength += 1 + wordLength;
        } else {
          line = word;
          lineLength = wordLength;
        }
      }
    }
    
    if (line && currentY < this.height) {
      this.write(x, currentY, line, textStyle);
      currentY++;
    }
    
    return currentY; // Return next available line
  }
  
  /**
   * Draw a horizontal line
   */
  horizontalLine(y: number, char = '─', textStyle = ''): void {
    const line = char.repeat(this.width);
    this.writeLine(y, line, textStyle);
  }
  
  /**
   * Set cursor position for input
   */
  setCursor(x: number, y: number): void {
    this.cursorX = Math.max(0, Math.min(x, this.width - 1));
    this.cursorY = Math.max(0, Math.min(y, this.height - 1));
  }
  
  /**
   * Show/hide cursor
   */
  showCursor(visible: boolean): void {
    this.cursorVisible = visible;
  }
  
  /**
   * Render only changed cells (diff render)
   */
  render(): void {
    let output = '';
    let lastStyle = '';
    
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const cell = this.buffer[y][x];
        const renderedCell = this.rendered[y][x];
        
        // Skip if unchanged
        if (cell.char === renderedCell.char && cell.style === renderedCell.style) {
          continue;
        }

        // Wide-char placeholder cell (right half of emoji/CJK):
        // If previously rendered something here, clear it with a space so there's no ghost.
        // The wide char itself (left cell) already moved the terminal cursor past this cell.
        if (cell.char === '') {
          if (renderedCell.char !== '') {
            // Previous char here was something visible — overwrite with space to clear ghost
            output += cursor.to(y + 1, x + 1);
            output += style.reset;
            lastStyle = '';
            output += ' ';
          }
          this.rendered[y][x] = { ...cell };
          continue;
        }
        
        // Move cursor and write
        output += cursor.to(y + 1, x + 1);
        
        if (cell.style !== lastStyle) {
          output += style.reset + this.outputStyle(cell.style);
          lastStyle = cell.style;
        }
        
        output += cell.char;
        
        // Update rendered buffer
        this.rendered[y][x] = { ...cell };
      }
    }
    
    // Reset style and position cursor
    output += style.reset;
    output += cursor.to(this.cursorY + 1, this.cursorX + 1);
    output += this.cursorVisible ? cursor.show : cursor.hide;
    
    if (output) {
      process.stdout.write(output);
    }
  }
  
  /**
   * Full render (no diff, redraw everything)
   */
  /**
   * Force the next `render()` to repaint every cell.
   *
   * The differential renderer skips a cell whose buffer value already matches
   * the shadow copy — correct only while nothing else writes to the terminal.
   * The inline overlays (session picker, confirm prompt) draw below the managed
   * area and scroll it, after which the shadow no longer describes what is on
   * screen and stale glyphs survive: most visibly a leftover character in
   * column 0 of the header, which the header never overwrites because it starts
   * at x = 1. Resizing already recovered by rebuilding both buffers; this is the
   * same recovery without making the user resize the window.
   */
  invalidate(): void {
    // Fill the shadow with a sentinel no real cell can hold, NOT with spaces.
    // createEmptyBuffer() fills with ' ', which still compares EQUAL to a blank
    // buffer cell — so every blank stayed skipped and column 0 of the header
    // (the wordmark starts at x = 1) was never emitted at all. Whatever the
    // terminal happened to show there survived indefinitely.
    const impossible = '\u0000';
    this.rendered = Array.from({ length: this.height }, () =>
      Array.from({ length: this.width }, () => ({ char: impossible, style: impossible })));
    process.stdout.write('\x1b[2J');
  }

  fullRender(): void {
    let output = cursor.hide + cursor.home;
    let lastStyle = '';
    
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const cell = this.buffer[y][x];
        
        if (cell.style !== lastStyle) {
          output += style.reset + this.outputStyle(cell.style);
          lastStyle = cell.style;
        }
        
        output += cell.char;
        
        // Update rendered buffer
        this.rendered[y][x] = { ...cell };
      }
      
      // Don't add newline after last row
      if (y < this.height - 1) {
        output += '\r\n';
      }
    }
    
    // Reset style and position cursor
    output += style.reset;
    output += cursor.to(this.cursorY + 1, this.cursorX + 1);
    output += this.cursorVisible ? cursor.show : cursor.hide;
    
    process.stdout.write(output);
  }
  
  /**
   * Initialize screen (hide cursor, clear)
   */
  init(): void {
    process.stdout.write(cursor.hide + screen.clear + cursor.home);
  }
  
  /**
   * Cleanup (show cursor, clear)
   */
  cleanup(): void {
    process.stdout.removeListener('resize', this.resizeHandler);
    this.resizeCallback = null;
    process.stdout.write(style.reset + screen.clear + cursor.home + cursor.show);
  }
}
