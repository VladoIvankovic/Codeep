/**
 * Step 3.5c3a A7, the drawn rows of the /settings panel, read back from the Screen's own buffer: the footer (a-b/n) never goes past the last row, the window
 * never starts past the last full window (a list that fits is never scrolled), the hint says what the keys of the selected row do, and a selected index
 * past the end of the rows (or no rows) draws and handles keys without throwing. Also: the panel's height follows the rows it was opened with.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ALL_SETTING_ROWS, handleSettingsKey, settingsFor, type SettingItem } from './components/Settings';

type Cell = { char: string; style: string };
type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown>;
  settingsState: { rows: readonly SettingItem[]; selectedIndex: number; editing: boolean; editValue: string };
  renderInlineSettings: (y: number, w: number, h: number) => void;
  renderChat: () => void;
};

/** The Screen's cell buffer (the Screen as data, not as its methods). */
const bufferOf = (internals: Internals) => internals.screen as unknown as { buffer: Cell[][] };

const GENERIC = settingsFor('generic');
const OPENROUTER = settingsFor('openrouter');
const ARROWS = '\u2190/\u2192';
const POINTER = '\u25ba';

let apps: App[] = [];
afterEach(async () => {
  // let a render scheduled by showSettings run against the stubbed Screen first
  await new Promise((resolve) => setImmediate(resolve));
  vi.restoreAllMocks();
  apps = [];
});

function newApp(width = 120): { app: App; internals: Internals } {
  const app = new App({
    onSubmit: async () => {}, onCommand: () => {}, onExit: () => {},
    getStatus: () => ({ version: '4.0.0', provider: 'Z.AI', model: 'glm-5.3', agentMode: 'on', projectPath: '/tmp/project', hasWriteAccess: true, sessionId: '', messageCount: 0 }),
  });
  const internals = app as unknown as Internals;
  process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
  for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) vi.spyOn(internals.screen, method).mockImplementation(() => {});
  Object.assign(internals.screen, { width, height: 40 });
  bufferOf(internals).buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
  apps.push(app);
  return { app, internals };
}

/** The panel drawn with `rows` and `selectedIndex` into the 16 lines the App gives it on a tall terminal: its lines as text. */
function draw(rows: readonly SettingItem[], selectedIndex: number, availableHeight = 16): string[] {
  const { internals } = newApp();
  internals.settingsState = { rows, selectedIndex, editing: false, editValue: '' };
  internals.renderInlineSettings(0, 120, availableHeight);
  return bufferOf(internals).buffer.slice(0, availableHeight).map((row) => row.map((c) => c.char).join('').trimEnd());
}

/** The labels of the rows drawn (line 0 is the separator, line 1 the title, then the rows, then the footer). */
const ALL_LABELS = ALL_SETTING_ROWS.map((r) => r.label);
// a label may hold ': ' itself (Confirm: delete_file, OpenRouter: Prefer): the longest label the line starts with, then ': '
const drawnLabels = (lines: string[], count: number): string[] => lines.slice(2, 2 + count).map((l) => {
  const rest = `${l.slice(4)} `;
  const found = ALL_LABELS.filter((label) => rest.startsWith(`${label}: `)).sort((a, b) => b.length - a.length)[0];
  return found ?? `<no row: ${l}>`;
});
const footer = (lines: string[], count: number): string => lines[2 + count];

describe('the /settings footer and window (step 3.5c3a A7)', () => {
  const L = GENERIC.length;

  it('at the last row: the window is the last 13 rows and the footer says (L-12 to L of L), not past the end', () => {
    const lines = draw(GENERIC, L - 1);
    expect(drawnLabels(lines, 13)).toEqual(GENERIC.slice(L - 13).map((r) => r.label));
    expect(footer(lines, 13)).toContain(`(${L - 12}-${L}/${L})`);
    expect(lines[2 + 12]).toContain(`${POINTER} ${GENERIC[L - 1].label}: `);
  });

  it('one row before the last: the same full window', () => {
    const lines = draw(GENERIC, L - 2);
    expect(drawnLabels(lines, 13)).toEqual(GENERIC.slice(L - 13).map((r) => r.label));
    expect(footer(lines, 13)).toContain(`(${L - 12}-${L}/${L})`);
    expect(lines[2 + 11]).toContain(`${POINTER} ${GENERIC[L - 2].label}: `);
  });

  it('in the middle the selected row keeps two rows below it in view, as before', () => {
    const lines = draw(GENERIC, 15);
    expect(drawnLabels(lines, 13)).toEqual(GENERIC.slice(5, 18).map((r) => r.label));
    expect(footer(lines, 13)).toContain(`(6-18/${L})`);
    expect(lines[2 + 10]).toContain(`${POINTER} ${GENERIC[15].label}: `);
  });

  it('at the top the window starts at the first row', () => {
    const lines = draw(GENERIC, 0);
    expect(drawnLabels(lines, 13)).toEqual(GENERIC.slice(0, 13).map((r) => r.label));
    expect(footer(lines, 13)).toContain(`(1-13/${L})`);
  });

  it('a list that fits is never scrolled: with 10 rows and the last selected, all 10 are drawn from the first, and there is no (a-b/n)', () => {
    const ten = GENERIC.slice(0, 10);
    const lines = draw(ten, 9);
    expect(drawnLabels(lines, 10)).toEqual(ten.map((r) => r.label));
    expect(footer(lines, 10)).toContain('Esc close');
    expect(footer(lines, 10)).not.toMatch(/\(\d+-\d+\/\d+\)/);
    expect(lines[2 + 9]).toContain(`${POINTER} ${ten[9].label}: `);
  });
});

describe('the hint of the selected row (step 3.5c3a A7)', () => {
  const hintOf = (rows: readonly SettingItem[], label: string): string => {
    const index = rows.findIndex((r) => r.label === label);
    expect(index, label).toBeGreaterThanOrEqual(0);
    const lines = draw(rows.slice(index, index + 1), 0);
    return lines[2];
  };

  it('a number row: adjust', () => {
    expect(hintOf(GENERIC, 'Temperature')).toMatch(new RegExp(`\\(${ARROWS} adjust\\)$`));
  });

  it('a select row: toggle', () => {
    expect(hintOf(GENERIC, 'Agent Mode')).toMatch(new RegExp(`\\(${ARROWS} toggle\\)$`));
    expect(hintOf(OPENROUTER, 'OpenRouter: Fallbacks')).toMatch(new RegExp(`\\(${ARROWS} toggle\\)$`));
  });

  it('a text row: Enter edit (Left and Right do nothing there)', () => {
    expect(hintOf(GENERIC, 'Telegram chat ID')).toMatch(/\(Enter edit\)$/);
    expect(hintOf(settingsFor('ollama'), 'Ollama Keep-Alive')).toMatch(/\(Enter edit\)$/);
  });

  it('a list row: Enter edit, empty clears', () => {
    expect(hintOf(OPENROUTER, 'OpenRouter: Prefer')).toMatch(/\(Enter edit, empty clears\)$/);
    expect(hintOf(OPENROUTER, 'OpenRouter: Ignore')).toMatch(/\(Enter edit, empty clears\)$/);
  });

  it('no hint while the row is being edited', () => {
    const { internals } = newApp();
    internals.settingsState = { rows: OPENROUTER, selectedIndex: OPENROUTER.findIndex((r) => r.label === 'OpenRouter: Prefer'), editing: true, editValue: 'x' };
    internals.renderInlineSettings(0, 120, 16);
    const text = bufferOf(internals).buffer.slice(0, 16).map((row) => row.map((c) => c.char).join('')).join('\n');
    expect(text).not.toContain('(Enter edit');
  });
});

describe('a selected index past the end of the rows (step 3.5c3a A6, A7)', () => {
  it('draws the rows there are, with the last one selected, and does not throw', () => {
    const five = GENERIC.slice(0, 5);
    const lines = draw(five, 40);
    expect(drawnLabels(lines, 5)).toEqual(five.map((r) => r.label));
    expect(lines[2 + 4]).toContain(`${POINTER} ${five[4].label}: `);
    expect(lines.filter((l) => l.includes(POINTER))).toHaveLength(1);
  });

  it('keys are taken inside the rows: Up from 40 is the next-to-last row, Down stays on the last, Enter edits the last', () => {
    const five = GENERIC.slice(0, 5);
    const state = { rows: five, selectedIndex: 40, editing: false, editValue: '' };
    expect(handleSettingsKey('up', false, state).newState.selectedIndex).toBe(3);
    expect(handleSettingsKey('down', false, state).newState.selectedIndex).toBe(4);
    expect(handleSettingsKey('escape', false, { ...state, selectedIndex: -3 }).newState.selectedIndex).toBe(0);
    const edit = handleSettingsKey('enter', false, { ...state, rows: [GENERIC[0], GENERIC[1]] });
    expect(edit.newState.selectedIndex).toBe(1);
    expect(edit.newState.editing).toBe(true);
  });

  it('no rows: nothing is drawn but the frame, keys do nothing, and Esc closes', () => {
    const lines = draw([], 3);
    expect(lines[1]).toBe('Settings');
    expect(lines[2]).toContain('Esc close');
    const state = { rows: [] as SettingItem[], selectedIndex: 3, editing: true, editValue: 'x' };
    for (const key of ['enter', 'down', 'up', 'left', 'right', 'a', 'backspace']) {
      const r = handleSettingsKey(key, false, state);
      expect(r.handled, key).toBe(true);
      expect(r.close, key).toBe(false);
      expect(r.notify, key).toBeUndefined();
    }
    expect(handleSettingsKey('typed', false, state, true).close).toBe(false);
    expect(handleSettingsKey('escape', false, state).close).toBe(true);
  });
});

describe('the height of the panel (step 3.5c3a A6)', () => {
  it('follows the rows /settings was opened with: 10 rows give the panel 14 lines, all of them give it 16', () => {
    for (const [rows, height] of [[GENERIC.slice(0, 10), 14], [GENERIC, 16]] as const) {
      const { app, internals } = newApp();
      const seen: number[] = [];
      vi.spyOn(internals as unknown as { renderInlineSettings: (y: number, w: number, h: number) => void }, 'renderInlineSettings').mockImplementation((_y, _w, h) => { seen.push(h); });
      app.showSettings(rows);
      internals.renderChat();
      expect(seen).toEqual([height]);
    }
  });
});

describe('the end of a field being edited stays in view (step 3.5c3a review C-3)', () => {
  const ELLIPSIS = '\u2026';
  const BLOCK = '\u2588';
  const PREFER = OPENROUTER.findIndex((r) => r.label === 'OpenRouter: Prefer');
  /** Where the value of a row starts: the pointer, the label and ': '. */
  const valueX = (label: string) => 4 + label.length + 2;
  const X = valueX('OpenRouter: Prefer');
  /** The cells of the selected line at `width` columns while row `index` of `rows` is edited with `editValue`. */
  const editLine = (editValue: string, width: number, rows: readonly SettingItem[] = OPENROUTER, index = PREFER) => {
    const { internals } = newApp(width);
    internals.settingsState = { rows, selectedIndex: index, editing: true, editValue };
    internals.renderInlineSettings(0, width, 16);
    const row = bufferOf(internals).buffer.find((r) => r.map((c) => c.char).join('').includes(`${rows[index].label}: `));
    expect(row, rows[index].label).toBeDefined();
    return (row as Cell[]).slice(0, width);
  };
  const text = (cells: Cell[]) => cells.map((c) => c.char).join('');
  const TEN = Array.from({ length: 10 }, (_, i) => `provider-${i}`).join(', ');

  it('at 80 columns a field longer than the line is drawn as an ellipsis and its end, with the block in the last column', () => {
    const cells = editLine(`${TEN}x`, 80);
    expect(cells[X].char).toBe(ELLIPSIS);
    expect(text(cells).slice(X + 1, 79)).toBe(`${TEN}x`.slice(-(79 - X - 1)));
    expect(cells[78].char).toBe('x');
    expect(cells[79].char).toBe(BLOCK);
  });

  it('Backspace changes the drawn line: the end moves back by one character', () => {
    const state = { rows: OPENROUTER, selectedIndex: PREFER, editing: true, editValue: `${TEN}x` };
    const before = editLine(state.editValue, 80);
    const after = editLine(handleSettingsKey('backspace', false, state).newState.editValue, 80);
    expect(text(after)).not.toBe(text(before));
    expect(after[78].char).toBe('9');
    expect(after[79].char).toBe(BLOCK);
  });

  it('a field that fits is drawn whole, without an ellipsis', () => {
    const cells = editLine('openai, x', 80);
    expect(text(cells).trimEnd().endsWith(`OpenRouter: Prefer: openai, x${BLOCK}`)).toBe(true);
    expect(text(cells)).not.toContain(ELLIPSIS);
  });

  it('exactly the room: a field of the cells left before the block is drawn whole, one more is cut', () => {
    const room = 80 - X - 1;
    const fits = editLine('a'.repeat(room), 80);
    expect(fits[X].char).toBe('a');
    expect(fits[79].char).toBe(BLOCK);
    expect(text(fits)).not.toContain(ELLIPSIS);
    const over = editLine(`b${'a'.repeat(room)}`, 80);
    expect(over[X].char).toBe(ELLIPSIS);
    expect(over[X + 1].char).toBe('a');
    expect(over[79].char).toBe(BLOCK);
  });

  it('counted in cells: a wide character takes two, and the block still lands in the last column', () => {
    const wide = '\u4e2d';
    const cells = editLine(wide.repeat(40), 80);
    expect(cells[X].char).toBe(ELLIPSIS);
    expect(cells.slice(X + 1, 79).filter((c) => c.char === wide)).toHaveLength((79 - X - 1) / 2);
    expect(cells[79].char).toBe(BLOCK);
  });

  it('a text row is drawn the same way: a long Ollama Keep-Alive field shows its end', () => {
    const rows = settingsFor('ollama');
    const index = rows.findIndex((r) => r.key === 'ollamaKeepAlive');
    const x = valueX(rows[index].label);
    const cells = editLine(`${'k'.repeat(100)}z`, 80, rows, index);
    expect(cells[x].char).toBe(ELLIPSIS);
    expect(cells[78].char).toBe('z');
    expect(cells[79].char).toBe(BLOCK);
  });
});
