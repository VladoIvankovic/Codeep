/**
 * Step 3.5c4b B1, the 72 rule at its source: say() sends a sentence WIDER than STATUS_ROOM cells into the chat as a system message and keeps one of
 * STATUS_ROOM cells or fewer a toast, in the role it is given. Widths are cells (ansi.ts stringWidth), never UTF-16 units: a CJK character is one unit and
 * two cells, U+1D400 (MATHEMATICAL BOLD CAPITAL A) is two units and one cell, so each kind of character is tried on both sides of the line.
 * The App is a recorder here; App.placement.test.ts draws the same rule through the real App.
 */
import { describe, expect, it } from 'vitest';
import { say } from './say';
import { STATUS_ROOM } from '../layout';
import type { AppCommandContext } from '../commands';

const CJK = '\u{4e2d}';
const BOLD_A = '\u{1d400}';

function recorder() {
  const calls: Array<[string, ...unknown[]]> = [];
  const app = {
    notify: (...args: unknown[]) => { calls.push(['notify', ...args]); },
    notifyWarn: (...args: unknown[]) => { calls.push(['notifyWarn', ...args]); },
    addMessage: (m: unknown) => { calls.push(['addMessage', m]); },
  };
  return { ctx: { app } as unknown as AppCommandContext, calls };
}

describe('say(): a toast up to STATUS_ROOM cells, a system message past it (step 3.5c4b B1)', () => {
  it('STATUS_ROOM is 72: the room of the status bar at 80 columns behind the 6-cell --yolo badge (80 - 2 - 6)', () => {
    expect(STATUS_ROOM).toBe(72);
  });

  it('72 plain cells: a toast (notify, no role); 73: a system message, and nothing on the toast', () => {
    const at = recorder();
    say(at.ctx, 'a'.repeat(72));
    expect(at.calls).toEqual([['notify', 'a'.repeat(72)]]);
    const over = recorder();
    say(over.ctx, 'b'.repeat(73));
    expect(over.calls).toEqual([['addMessage', { role: 'system', content: 'b'.repeat(73) }]]);
  });

  it('a role is kept for a toast (notifyWarn with that role and the default duration) and lost for a system message', () => {
    const toast = recorder();
    say(toast.ctx, 'w'.repeat(72), 'warning');
    expect(toast.calls).toEqual([['notifyWarn', 'w'.repeat(72), undefined, 'warning']]);
    const other = recorder();
    say(other.ctx, 'r'.repeat(10), 'warningToast');
    expect(other.calls).toEqual([['notifyWarn', 'r'.repeat(10), undefined, 'warningToast']]);
    const chat = recorder();
    say(chat.ctx, 'w'.repeat(73), 'warning');
    expect(chat.calls).toEqual([['addMessage', { role: 'system', content: 'w'.repeat(73) }]]);
  });

  it('CJK, two cells each: 36 of them (72 cells, 36 units) are a toast; 71 ASCII and one CJK (72 units, 73 cells) are a system message', () => {
    const at = recorder();
    say(at.ctx, CJK.repeat(36));
    expect(at.calls.map((c) => c[0])).toEqual(['notify']);
    // 71 ASCII and one CJK: 72 UTF-16 units but 73 cells
    const over = recorder();
    const text = `${'c'.repeat(71)}${CJK}`;
    expect(text.length).toBe(72);
    say(over.ctx, text);
    expect(over.calls).toEqual([['addMessage', { role: 'system', content: text }]]);
  });

  it('U+1D400, one cell in two units: 72 of them (144 units) are still a toast; 73 are a system message', () => {
    const at = recorder();
    const text = BOLD_A.repeat(72);
    expect(text.length).toBe(144);
    say(at.ctx, text);
    expect(at.calls).toEqual([['notify', text]]);
    const over = recorder();
    say(over.ctx, BOLD_A.repeat(73));
    expect(over.calls.map((c) => c[0])).toEqual(['addMessage']);
  });

  it('an empty sentence is a toast (0 cells), as notify had it', () => {
    const at = recorder();
    say(at.ctx, '');
    expect(at.calls).toEqual([['notify', '']]);
  });
});
