/**
 * Intro animation component - matches Ink version style
 */

import { Screen } from '../Screen';
import { style } from '../ansi';
import { PRIMARY_COLOR, LOGO_LINES as LOGO } from './uiConstants';
import {
  MASCOT_FRAMES,
  layoutLogoWithMascot,
  introMascotFrame,
  drawMascot as paintMascot,
  drawTileStrip,
  type LogoLayout,
  type MascotFrame,
} from './mascot';

const TAGLINE = 'Deep into Code.';
export const GLITCH_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ@#$%&*<>?/;:[]=';

/**
 * Show intro animation with decrypt effect
 */
export async function showIntro(screen: Screen, duration: number = 1500): Promise<void> {
  const { width, height } = screen.getSize();
  
  // Mascot + logo centred as one block (logo alone on narrow terminals)
  const layout = layoutLogoWithMascot(width);
  const startX = layout.logoX;
  const startY = Math.floor((height - layout.height) / 2) - 1 + layout.logoDy;
  const logoHeight = LOGO.length;
  
  screen.showCursor(false);
  
  // Phase 1: Initial noise (500ms)
  const noiseFrames = 10;
  for (let frame = 0; frame < noiseFrames; frame++) {
    screen.clear();
    drawMascot(screen, layout, startY, MASCOT_FRAMES.idle);
    
    for (let i = 0; i < LOGO.length; i++) {
      const noiseLine = generateNoiseLine(LOGO[i]);
      screen.write(startX, startY + i, noiseLine, PRIMARY_COLOR + style.bold);
    }
    
    screen.fullRender();
    await sleep(50);
  }
  
  // Phase 2: Decrypt animation (1000ms)
  const decryptDuration = duration - 500;
  const startTime = Date.now();
  
  while (Date.now() - startTime < decryptDuration) {
    const progress = (Date.now() - startTime) / decryptDuration;
    
    screen.clear();
    drawMascot(screen, layout, startY, introMascotFrame(Date.now() - startTime, decryptDuration));
    
    for (let i = 0; i < LOGO.length; i++) {
      const decryptedLine = getDecryptedLine(LOGO[i], progress);
      screen.write(startX, startY + i, decryptedLine, PRIMARY_COLOR + style.bold);
    }
    
    // Show tagline (and the tile strip under the wordmark) when mostly decrypted
    if (progress > 0.7) {
      const taglineX = Math.floor((width - TAGLINE.length) / 2);
      screen.write(taglineX, startY + logoHeight + 1, TAGLINE, PRIMARY_COLOR);
      drawTileStrip(screen, startX, startY + logoHeight, LOGO[0].length);
    }
    
    screen.fullRender();
    await sleep(16); // ~60 FPS
  }
  
  // Phase 3: Final state
  screen.clear();
  drawMascot(screen, layout, startY, MASCOT_FRAMES.idle);
  
  for (let i = 0; i < LOGO.length; i++) {
    screen.write(startX, startY + i, LOGO[i], PRIMARY_COLOR + style.bold);
  }
  
  const taglineX = Math.floor((width - TAGLINE.length) / 2);
  screen.write(taglineX, startY + logoHeight + 1, TAGLINE, PRIMARY_COLOR);
  drawTileStrip(screen, startX, startY + logoHeight, LOGO[0].length);
  
  screen.fullRender();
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

/**
 * Draw the mascot beside the logo (whose top line is `logoY`), if it fits.
 * Never goes through the noise/decrypt effect.
 */
function drawMascot(screen: Screen, layout: LogoLayout, logoY: number, frame: MascotFrame): void {
  if (layout.mascotX === null) return;
  paintMascot(screen, layout.mascotX, logoY - layout.logoDy, frame);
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
  const { width, height } = screen.getSize();
  
  const layout = layoutLogoWithMascot(width);
  const startX = layout.logoX;
  const startY = Math.floor((height - layout.height) / 2) - 1 + layout.logoDy;
  const logoHeight = LOGO.length;
  
  screen.clear();
  drawMascot(screen, layout, startY, MASCOT_FRAMES.idle);
  
  for (let i = 0; i < LOGO.length; i++) {
    screen.write(startX, startY + i, LOGO[i], PRIMARY_COLOR + style.bold);
  }
  
  const taglineX = Math.floor((width - TAGLINE.length) / 2);
  screen.write(taglineX, startY + logoHeight + 1, TAGLINE, PRIMARY_COLOR);
  drawTileStrip(screen, startX, startY + logoHeight, LOGO[0].length);
  
  screen.showCursor(false);
  screen.fullRender();
}
