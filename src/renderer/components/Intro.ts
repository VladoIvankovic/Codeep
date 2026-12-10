/**
 * The animated and static terminal signatures.
 */

import { Screen } from '../Screen';
import { palette } from '../palette';
import { LOGO_LINES as LOGO } from './uiConstants';
import { BOT_ROWS, drawSignature, type BotState } from './mascot';

const TAGLINE = 'Deep into Code.';
export const GLITCH_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ@#$%&*<>?/;:[]=';

/**
 * Show intro animation with decrypt effect
 */
export async function showIntro(screen: Screen, duration: number = 1500): Promise<void> {
  screen.showCursor(false);
  
  // Phase 1: Initial noise (500ms)
  const noiseFrames = 10;
  for (let frame = 0; frame < noiseFrames; frame++) {
    paintBootFrame(screen, null);
    await sleep(50);
  }
  
  // Phase 2: Decrypt animation (1000ms)
  const decryptDuration = duration - 500;
  const startTime = Date.now();
  
  while (Date.now() - startTime < decryptDuration) {
    const progress = (Date.now() - startTime) / decryptDuration;
    
    paintBootFrame(screen, progress);
    await sleep(16); // ~60 FPS
  }
  
  paintIntro(screen, LOGO, 'ready', true);
  await sleep(200);
}

/**
 * Generate noise line (random glitch characters)
 */
export function generateNoiseLine(original: string): string {
  let result = '';
  for (const char of original) {
    if (char === ' ' && Math.random() > 0.1) {
      result += ' ';
    } else {
      result += GLITCH_CHARS.charAt(Math.floor(Math.random() * GLITCH_CHARS.length));
    }
  }
  return result;
}

/**
 * Get partially decrypted line based on progress
 */
export function getDecryptedLine(original: string, progress: number): string {
  let result = '';
  
  for (let i = 0; i < original.length; i++) {
    const char = original[i];
    const threshold = original.length > 0 ? i / original.length : 0;
    
    // Character is decrypted if progress is past its threshold (with some randomness)
    const isDecrypted = progress >= threshold - 0.1 && Math.random() > 0.2;
    
    if (char === ' ') {
      result += ' ';
    } else if (isDecrypted || progress > 0.95) {
      result += char;
    } else {
      result += GLITCH_CHARS.charAt(Math.floor(Math.random() * GLITCH_CHARS.length));
    }
  }
  
  return result;
}

/** A null progress is the noise phase; zero is the first decrypt frame. */
export function paintBootFrame(screen: Screen, progress: number | null): void {
  const settled = progress !== null && progress > 0.7;
  const lines = progress === null ? LOGO.map(generateNoiseLine) : LOGO.map(line => getDecryptedLine(line, progress));
  paintIntro(screen, lines, progress === null ? 'sleeping' : settled ? 'ready' : 'thinking', settled);
}

function paintIntro(screen: Screen, lines: readonly string[], state: BotState, settled: boolean): void {
  const { width, height } = screen.getSize();
  const y = Math.max(0, Math.floor((height - BOT_ROWS - 2) / 2));
  screen.clear();
  if (height < BOT_ROWS) screen.write(Math.floor((width - 6) / 2), 1, 'CODEEP', palette.primary);
  else drawSignature(screen, width, y, lines, state, true);
  if (settled && y + BOT_ROWS + 1 < height) {
    screen.write(Math.floor((width - TAGLINE.length) / 2), y + BOT_ROWS + 1, TAGLINE, palette.path);
  }
  screen.fullRender();
}

/**
 * Simple sleep helper
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Quick version without animation (for fast startup)
 */
export function showLogoStatic(screen: Screen): void {
  screen.showCursor(false);
  paintIntro(screen, LOGO, 'ready', true);
}
