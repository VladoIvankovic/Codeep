import type { Screen } from '../Screen';
import { elideMiddle, style, stringWidth } from '../ansi';
import { cutToCells } from '../layout';
import { palette } from '../palette';
import { PRIMARY_COLOR } from './uiConstants';

export function renderSuggestionList(
  screen: Screen,
  startY: number,
  kind: 'file' | 'command',
  index: number,
  items: { name: string; detail: string }[],
): void {
  const { width, height } = screen.getSize();
  const files = kind === 'file';
  const count = Math.min(items.length, files ? 8 : 9, height - startY - 3);
  if (count < 1) return;
  const first = Math.max(0, Math.min(index - Math.floor(count / 2), items.length - count));
  const counter = `${index + 1} / ${items.length}`;
  screen.horizontalLine(startY, '─', palette.separator);
  screen.write(2, startY + 1, files ? 'Add file to context' : 'Command palette', PRIMARY_COLOR + style.bold);
  screen.write(width - counter.length - 2, startY + 1, counter, palette.hint);

  const longest = items.reduce((size, item) => Math.max(size, stringWidth(item.name)), 0);
  const column = Math.min(Math.floor(width * (files ? 0.6 : 0.5)), Math.max(20, longest + 7));
  items.slice(first, first + count).forEach(({ name, detail }, i) => {
    const active = first + i === index;
    const y = startY + 2 + i;
    if (active) screen.write(2, y, '❯', PRIMARY_COLOR);
    const label = (files ? '@' : '/') + name;
    const room = detail ? column - 6 : width - 5;
    screen.write(4, y, files ? elideMiddle(label, room) : cutToCells(label, room),
      active ? PRIMARY_COLOR + style.bold : palette.path);
    if (detail) {
      const budget = width - column - 1;
      screen.write(column, y, files ? elideMiddle(detail, budget) : cutToCells(detail, budget),
        active ? style.bold : palette.secondaryText);
    }
  });
  const insert = files ? 'Tab' : 'Tab/Enter';
  screen.write(2, startY + 2 + count, `↑↓ Move   ${insert} Insert   Esc Close`, palette.hint);
}
