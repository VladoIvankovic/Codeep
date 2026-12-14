import { safeText } from '../../providers/index';
import { style, stringWidth } from '../ansi';
import type { Screen } from '../Screen';
import type { SessionItem } from '../handlers';
import { palette } from '../palette';
import { truncateMiddle } from './AgentTimeline';

export function matchingSessions(items: SessionItem[], query: string): SessionItem[] {
  const needle = query.trim().toLowerCase();
  return needle ? items.filter(item => [item.title, item.name].some(value => value?.toLowerCase().includes(needle))) : items;
}

interface SessionView {
  items: SessionItem[];
  total: number;
  index: number;
  query: string | null;
  deleting: boolean;
  canDelete: boolean;
  current?: string;
}

export function drawSessions(screen: Screen, view: SessionView): void {
  const { width, height } = screen.getSize();
  const { items, index, query, deleting, current } = view;
  const left = Math.max(2, Math.floor((width - 96) / 2));
  const room = width - 2 * left;
  const count = Math.min(12, height - 8, Math.max(3, view.total));
  const top = Math.floor((height - count - 8) / 2);
  const first = Math.max(0, Math.min(index - Math.floor(count / 2), items.length - count));
  const counter = `${items.length ? index + 1 : 0} / ${items.length}`;
  const selected = items[index];
  const clean = (text: string) => safeText(text, text.length);
  screen.showCursor(false);
  screen.write(left, top, 'CODEEP', palette.primary + style.bold);
  screen.write(left + 9, top, deleting ? 'Delete session?' : 'Sessions', style.bold);
  screen.write(left + room - counter.length, top, counter, palette.hint);
  const prompt = deleting ? 'Enter deletes · Esc cancels' : query === null
    ? '/ Search by title or ID' : '/ ' + truncateMiddle(clean(query), room - 3) + '█';
  screen.write(left, top + 2, prompt, deleting ? palette.warning : query === null ? palette.secondaryText : style.bold);
  screen.write(left, top + 3, '─'.repeat(room), palette.separator);
  if (!items.length) screen.write(left, top + 4, query ? 'No matches. Esc clears the search.' : 'No saved sessions. N starts a chat.', palette.hint);
  items.slice(first, first + count).forEach((item, i) => {
    const y = top + 4 + i;
    const active = first + i === index;
    const date = new Date(item.createdAt);
    const day = Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-US', {month:'short', day:'numeric', ...(room >= 64 ? { year:'numeric' } : {})});
    const meta = `${item.messageCount} msg · ${day}`;
    const title = clean(item.title || item.name);
    if (active) screen.write(left, y, deleting ? '×' : '❯', palette.primary);
    if (item.name === current) screen.write(left + 2, y, '●', palette.path);
    screen.write(left + 4, y, truncateMiddle(title, room - stringWidth(meta) - 6), active ? palette.primary + style.bold : '');
    screen.write(left + room - stringWidth(meta), y, meta, palette.secondaryText);
  });
  const bottom = top + 4 + count;
  screen.write(left, bottom, '─'.repeat(room), palette.separator);
  if (selected) {
    const label = deleting ? 'Delete ' : selected.name === current ? 'Current · ' : 'ID · ';
    screen.write(left, bottom + 1, label + truncateMiddle(clean(selected.name), room - stringWidth(label)), deleting ? palette.warning : palette.hint);
  }
  const keys = deleting ? 'Enter Delete   Esc Cancel' : query !== null ? '↑↓ Move   Enter Resume   Esc Clear'
    : room < 56 ? '↑↓ Move  Enter Open  N New' + (view.canDelete ? '  D Delete' : '  Esc Back')
    : '↑↓ Move   Enter Resume   N New' + (view.canDelete ? '   D Delete' : '') + (current !== undefined ? '   Esc Back' : '');
  screen.write(left, bottom + 3, keys, palette.hint);
}
