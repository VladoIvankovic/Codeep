/**
 * In the default palette teal is both "set" (`success`) and "being edited" (`path`), so the value being edited
 * carries one more cue than its colour: it is underlined. Read back from the Screen's own buffer.
 */
import { describe, it, expect } from 'vitest';
import { App } from './App';
import { settingsFor } from './components/Settings';
import { palette } from './palette';

type Cell = { char: string; style: string };
// Step 3.5c3a A6: the panel draws the rows it was opened with; these are the rows of a generic provider.
const SETTINGS = settingsFor('generic');

function settingsRow(editing: boolean): Cell[] {
  const app = new App({
    onSubmit: async () => {},
    onCommand: () => {},
    onExit: () => {},
    getStatus: () => ({
      version: '4.0.0', provider: 'Z.AI', model: 'glm-5.3', agentMode: 'on',
      projectPath: '/tmp/project', hasWriteAccess: true, sessionId: '', messageCount: 0,
    }),
  });
  const screen = (app as unknown as { screen: Record<string, unknown> }).screen;
  // Detach the Screen's resize listener so these Apps don't pile up on stdout, and size its buffer.
  process.stdout.removeListener('resize', screen.resizeHandler as () => void);
  Object.assign(screen, { width: 100, height: 40 });
  screen.buffer = (screen.createEmptyBuffer as () => unknown).call(screen);
  Object.assign(app as unknown as Record<string, unknown>, { settingsState: { rows: SETTINGS, selectedIndex: 0, editing, editValue: 'abc' } });
  (app as unknown as { renderInlineSettings: (y: number, w: number, h: number) => void }).renderInlineSettings(0, 100, 30);
  // row 0 is the separator, row 1 the title, the first setting is row 2
  return (screen.buffer as Cell[][])[2];
}

describe('the inline settings value', () => {
  const valueX = 4 + SETTINGS[0].label.length + 2;

  it('is teal and underlined while it is being edited', () => {
    const cell = settingsRow(true)[valueX];
    expect(cell.char).toBe('a');
    expect(cell.style).toContain(palette.path);
    expect(cell.style).toContain('\x1b[4m');
  });

  it('is teal and not underlined when it is only set', () => {
    const cell = settingsRow(false)[valueX];
    expect(cell.style).toContain(palette.success);
    expect(cell.style).not.toContain('\x1b[4m');
  });
});
