import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { StatusInfo } from './components/Status';
import { stripAnsi } from './ansi';
import { MASCOT_FRAMES, MASCOT_WIDTH, MASCOT_HEIGHT, MASCOT_GAP, mascotText } from './components/mascot';
import { LOGO_LINES } from './components/uiConstants';

/**
 * Renders one row of the App's own Screen and returns what landed on it.
 *
 * The header and status bar are private render helpers, so we drive them
 * directly and capture every `screen.write` instead of reaching into the
 * Screen's buffer.
 */
function renderRow(
  method: 'renderPersistentHeader' | 'renderStatusBar',
  status: Partial<StatusInfo>,
  width: number,
  mutate: (app: App) => void = () => {},
): string {
  const app = new App({
    onSubmit: async () => {},
    onCommand: () => {},
    onExit: () => {},
    getStatus: () => ({
      version: '2.16.0',
      provider: 'OpenAI',
      model: 'gpt-5.6-terra',
      agentMode: 'on',
      projectPath: '/tmp/project',
      hasWriteAccess: true,
      sessionId: 'abcdef1234',
      messageCount: 2,
      ...status,
    }),
  });
  mutate(app);

  const screen = (app as unknown as { screen: { write: (...args: unknown[]) => void } }).screen;
  const written: string[] = [];
  vi.spyOn(screen, 'write').mockImplementation((...args: unknown[]) => {
    written.push(stripAnsi(String(args[2])));
  });

  const render = (app as unknown as Record<string, (...args: number[]) => void>)[method];
  if (method === 'renderPersistentHeader') render.call(app, width);
  else render.call(app, 0, width);
  return written.join('');
}

describe('renderStatusBar', () => {
  const streaming = (app: App) => {
    (app as unknown as { isStreaming: boolean }).isStreaming = true;
  };
  const stats = {
    totalTokens: 48_720,
    promptTokens: 37_140,
    completionTokens: 11_580,
    requestCount: 9,
    estimatedCost: 0.2846,
    billableCost: 0.2846,
    hasFlatFeeUsage: false,
  };

  it('keeps "Esc to stop" on a wide terminal that also shows resource estimates', () => {
    const row = renderRow('renderStatusBar', { tokenStats: stats }, 140, streaming);
    expect(row).toContain('Esc to stop');
    expect(row).toContain('energy');
  });

  it('drops the resource estimate before the hint when space is tight', () => {
    const row = renderRow('renderStatusBar', { tokenStats: stats }, 120, streaming);
    expect(row).toContain('Esc to stop');
  });

  it('shows "in plan" instead of a price when all usage is flat-fee', () => {
    const row = renderRow(
      'renderStatusBar',
      { tokenStats: { ...stats, estimatedCost: 0.2846, billableCost: 0, hasFlatFeeUsage: true } },
      140,
      streaming,
    );
    expect(row).toContain('cost in plan');
    expect(row).not.toContain('0.28');
    expect(row).toContain('Esc to stop');
  });

  it('keeps the price and flags the plan usage in a mixed session', () => {
    const row = renderRow(
      'renderStatusBar',
      { tokenStats: { ...stats, estimatedCost: 0.2846, billableCost: 0.19, hasFlatFeeUsage: true } },
      140,
      streaming,
    );
    expect(row).toContain('cost $0.19 + in plan');
    expect(row).toContain('Esc to stop');
  });

  it('keeps "Esc to stop" at the narrow end of the wide footer with the longest cost segment', () => {
    // Worst case for the left segment: a sub-cent billable amount (4 decimals)
    // plus the "+ in plan" suffix plus the effort chip, at the 110-column
    // threshold where the wide footer kicks in.
    const row = renderRow(
      'renderStatusBar',
      {
        tokenStats: { ...stats, billableCost: 0.0028, hasFlatFeeUsage: true },
        reasoningEffort: 'max',
      },
      110,
      streaming,
    );
    expect(row).toContain('cost $0.0028 + in plan');
    expect(row).toContain('Esc to stop');
  });

  it('shows the reasoning-effort chip in the wide footer', () => {
    const row = renderRow(
      'renderStatusBar',
      { tokenStats: stats, reasoningEffort: 'max' },
      140,
      streaming,
    );
    expect(row).toContain('effort max');
  });
});

describe('renderPersistentHeader', () => {
  it('still renders the branch segment when the name must be truncated', () => {
    const branch = 'codex/' + 'a'.repeat(200);
    const row = renderRow('renderPersistentHeader', { branch }, 150);
    expect(row).toContain('branch: ');
    expect(row).toContain('codex/');
  });

  it('renders a short branch name in full', () => {
    const row = renderRow('renderPersistentHeader', { branch: 'main' }, 150);
    expect(row).toContain('branch: ');
    expect(row).toContain('main');
  });
});

describe('renderIntro', () => {
  type Write = { x: number; y: number; text: string };

  /** An App on a `width`×30 Screen that captures every write instead of drawing. */
  function introApp(width: number) {
    const app = new App({
      onSubmit: async () => {},
      onCommand: () => {},
      onExit: () => {},
      getStatus: () => ({
        version: '3.8.1', provider: 'OpenAI', model: 'gpt-5.6-terra', agentMode: 'on',
        projectPath: '/tmp/project', hasWriteAccess: true, sessionId: '', messageCount: 0,
      }),
    });
    const screen = (app as unknown as { screen: Record<string, (...args: unknown[]) => unknown> }).screen;
    // Detach the Screen's resize listener so these Apps don't pile up on stdout.
    process.stdout.removeListener('resize', screen.resizeHandler as () => void);
    vi.spyOn(screen, 'getSize').mockReturnValue({ width, height: 30 });
    vi.spyOn(screen, 'fullRender').mockImplementation(() => {});
    const writes: Write[] = [];
    vi.spyOn(screen, 'write').mockImplementation((...args: unknown[]) => {
      writes.push({ x: args[0] as number, y: args[1] as number, text: stripAnsi(String(args[2])) });
    });
    return { app, screen, writes };
  }

  /** Render one intro frame at `width`×30 and capture every write. */
  function renderIntro(width: number, phase: 'init' | 'decrypt', progress: number): Write[] {
    const { app, writes } = introApp(width);
    Object.assign(app as unknown as Record<string, unknown>, { introPhase: phase, introProgress: progress });
    (app as unknown as { renderIntro: () => void }).renderIntro.call(app);
    return writes;
  }

  const TAGLINE = 'Deep into Code.';

  /**
   * A late frame of the decrypt, with every wordmark character decrypted so it is comparable verbatim. The app never
   * renders the 'done' phase (finishIntro() drops showIntro with it), so this is the last thing a user can see.
   */
  function renderSettled(width: number): Write[] {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.95);
    try {
      return renderIntro(width, 'decrypt', 0.95);
    } finally {
      random.mockRestore();
    }
  }

  /** The wordmark lines among the writes: whole lines, not the one-cell writes of the mascot and the strip. */
  const wordmarkWrites = (writes: Write[]): Write[] => writes.filter(w => w.text.length > 1 && w.text !== TAGLINE);

  /**
   * Every mascot drawn in `writes`, as text. The mascot is drawn cell by cell
   * and its first cell (line 0, column 4) is the first write of each frame, so
   * a write there starts the next one. Blank cells are not written: they stay ' '.
   */
  function mascotsDrawn(writes: Write[], mascotX: number, top: number): string[] {
    const frames: string[][][] = [];
    for (const w of writes) {
      if (w.text.length !== 1 || w.x < mascotX || w.x >= mascotX + MASCOT_WIDTH || w.y < top || w.y >= top + MASCOT_HEIGHT) continue;
      if (w.x === mascotX + 4 && w.y === top) frames.push(Array.from({ length: MASCOT_HEIGHT }, () => Array<string>(MASCOT_WIDTH).fill(' ')));
      frames[frames.length - 1][w.y - top][w.x - mascotX] = w.text;
    }
    return frames.map(frame => frame.map(row => row.join('')).join('\n'));
  }
  const text = (frame: (typeof MASCOT_FRAMES)[keyof typeof MASCOT_FRAMES]): string => mascotText(frame).join('\n');
  const MASCOT_X_120 = Math.floor((120 - (MASCOT_WIDTH + MASCOT_GAP + LOGO_LINES[0].length)) / 2);
  const MASCOT_TOP_120 = Math.floor((30 - MASCOT_HEIGHT - 2) / 2);

  it('draws the mascot left of the wordmark, wordmark centred on the mascot lines, tile strip under it', () => {
    const writes = renderSettled(120);
    // 0.95 of the decrypt is inside its closing blink
    expect(mascotsDrawn(writes, MASCOT_X_120, MASCOT_TOP_120)).toEqual([text(MASCOT_FRAMES.blink)]);

    const logo = wordmarkWrites(writes);
    expect(logo.map(w => w.text)).toEqual([...LOGO_LINES]);
    expect(logo[0].x).toBe(MASCOT_X_120 + MASCOT_WIDTH + MASCOT_GAP);
    expect(logo[0].y).toBe(MASCOT_TOP_120 + 2);

    // The strip: one full-block cell per wordmark column, on the line under it.
    const stripY = logo[logo.length - 1].y + 1;
    const strip = writes.filter(w => w.text === '█' && w.y === stripY && w.x >= logo[0].x);
    expect(strip.map(w => w.x)).toEqual(Array.from({ length: LOGO_LINES[0].length }, (_, i) => logo[0].x + i));

    // and the tagline, centred, a line below the mascot's block
    const tagline = writes.filter(w => w.text === TAGLINE);
    expect(tagline).toHaveLength(1);
    expect(tagline[0].y).toBe(MASCOT_TOP_120 + MASCOT_HEIGHT + 1);
    expect(tagline[0].x).toBe(Math.floor((120 - TAGLINE.length) / 2));
  });

  it('shows the tagline and the tile strip only once the wordmark is mostly decrypted', () => {
    const early = renderIntro(120, 'decrypt', 0.69);
    expect(early.some(w => w.text === TAGLINE)).toBe(false);
    expect(early.filter(w => w.text === '█' && w.x >= MASCOT_X_120 + MASCOT_WIDTH + MASCOT_GAP && w.y === MASCOT_TOP_120 + 6)).toHaveLength(0);
    const late = renderIntro(120, 'decrypt', 0.71);
    expect(late.some(w => w.text === TAGLINE)).toBe(true);
    expect(late.filter(w => w.text === '█' && w.x >= MASCOT_X_120 + MASCOT_WIDTH + MASCOT_GAP && w.y === MASCOT_TOP_120 + 6)).toHaveLength(LOGO_LINES[0].length);
    // never during the noise phase
    const noise = renderIntro(120, 'init', 0.9);
    expect(noise.some(w => w.text === TAGLINE)).toBe(false);
  });

  it('glances left a little way into the decrypt', () => {
    // 0.3 × 1500 ms = 450 ms → second step of centre → left → centre → right.
    const writes = renderIntro(120, 'decrypt', 0.3);
    expect(mascotsDrawn(writes, MASCOT_X_120, MASCOT_TOP_120)).toEqual([text(MASCOT_FRAMES.lookLeft)]);
  });

  it('shows the plain idle mascot during the noise phase', () => {
    const writes = renderIntro(120, 'init', 0.5);
    expect(mascotsDrawn(writes, MASCOT_X_120, MASCOT_TOP_120)).toEqual([text(MASCOT_FRAMES.idle)]);
  });

  it('starts the decrypt looking ahead and blinks exactly once over a real startIntro run', () => {
    vi.useFakeTimers();
    // The last noise tick leaves a random introProgress behind; 0.95 would
    // land the first decrypt frame on the blink if it leaked through.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.95);
    try {
      const { app, screen, writes } = introApp(120);
      // The chat screen drawn once the intro hands over.
      vi.spyOn(screen, 'render').mockImplementation(() => {});
      let introWrites = -1;
      app.startIntro(() => { introWrites = writes.length; });
      vi.advanceTimersByTime(3000);
      expect(introWrites).toBeGreaterThan(0);

      // One mascot per rendered frame; collapse repeats into the sequence.
      const byText = new Map(Object.entries(MASCOT_FRAMES).map(([name, frame]) => [text(frame), name]));
      const frames = mascotsDrawn(writes.slice(0, introWrites), MASCOT_X_120, MASCOT_TOP_120).map(t => byText.get(t));
      expect(frames.every(Boolean)).toBe(true);
      const seq = frames.filter((name, i) => name !== frames[i - 1]);
      expect(seq).toEqual(['idle', 'lookLeft', 'idle', 'lookRight', 'idle', 'blink']);

      // What the real run puts on screen in its last stretch: the tagline and the strip, which the old 'done'
      // branch could never draw because the intro hands over before that phase is rendered.
      const seen = writes.slice(0, introWrites);
      expect(seen.some(w => w.text === TAGLINE)).toBe(true);
      const logoX = MASCOT_X_120 + MASCOT_WIDTH + MASCOT_GAP;
      const stripCells = seen.filter(w => w.text === '█' && w.x >= logoX && w.y === MASCOT_TOP_120 + 6);
      expect(new Set(stripCells.map(w => w.x)).size).toBe(LOGO_LINES[0].length);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('falls back to the wordmark alone when the terminal is too narrow', () => {
    const width = MASCOT_WIDTH + MASCOT_GAP + LOGO_LINES[0].length + 3;
    const all = renderSettled(width);
    const writes = wordmarkWrites(all);
    expect(writes.map(w => w.text)).toEqual([...LOGO_LINES]);
    expect(writes[0].x).toBe(Math.floor((width - LOGO_LINES[0].length) / 2));
    // Same vertical centring as before the mascot: the logo lines + gap + tagline.
    expect(writes[0].y).toBe(Math.floor((30 - LOGO_LINES.length - 2) / 2));
    // No mascot cell anywhere: the only one-cell writes are the strip, on the line under the wordmark.
    const cells = all.filter(w => w.text.length === 1);
    expect(cells.length).toBe(LOGO_LINES[0].length);
    expect(new Set(cells.map(w => w.y))).toEqual(new Set([writes[writes.length - 1].y + 1]));
  });
});
