import { showControlsInline } from '../../utils/controlChars';
import { stringWidth, style } from '../ansi';
import { wrapCells } from '../layout';
import { drawBot } from './mascot';
import { truncateMiddle } from './AgentTimeline';
import { palette } from '../palette';
import type { Screen } from '../Screen';
import { helpCategories, keyboardShortcuts } from './Help';
import { wrapWords } from './LoginPanel';
import type { StatusInfo } from './Status';

interface Row { label: string; value?: string; section?: boolean; stacked?: boolean; }

function helpRows(query: string, width: number, column: number): Row[] {
  const rows: Row[] = [];
  const needle = query.trim().toLowerCase();
  const groups = [...helpCategories, { title: 'Keyboard Shortcuts', items: keyboardShortcuts }];
  const direct = (group: typeof groups[number]) => group.items.some(item => item.key.toLowerCase().includes(needle));
  if (needle) groups.sort((a, b) => Number(direct(b)) - Number(direct(a)));
  for (const group of groups) {
    const matches = group.items.filter(({key, description}) =>
      [group.title, key, description].some(part => part.toLowerCase().includes(needle)));
    if (!matches.length) continue;
    rows.push({ label: group.title, section: true });
    for (const {key, description} of matches) {
      if (width < 56 || stringWidth(key) > column - 2) {
        for (const label of wrapWords(key, width)) rows.push({ label });
        for (const value of wrapWords(description, width - 2)) rows.push({ label: '', value: '  ' + value, stacked: true });
      } else {
        wrapWords(description, width - column).forEach((value, i) => rows.push({ label: i ? '' : key, value }));
      }
    }
  }
  return rows;
}

function statusRows(status: StatusInfo, room: number, size: string): Row[] {
  const rows: Row[] = [];
  const field = (label: string, text: string) => {
    wrapCells(showControlsInline(text), room).forEach((value, i) => rows.push({label: i ? '' : label, value}));
  };
  rows.push({ label: 'Connection', section: true });
  field('Provider', status.provider === 'Unknown' ? 'Unknown · /provider add' : status.provider || 'Use /provider add');
  field('Model', status.model || 'Use /model');
  if (status.reasoningEffort) field('Reasoning', status.reasoningEffort);
  field('Agent mode', status.agentMode.toUpperCase());
  rows.push({ label: 'Workspace', section: true });
  field('Project', status.projectPath);
  if (status.branch) field('Branch', status.branch);
  field('Access', status.hasWriteAccess ? 'Read & Write' : status.hasProjectContext === false ? 'Chat only'
    : status.hasProjectContext ? 'Read Only' : 'No write access');
  field('Session', status.sessionId || 'New');
  field('Messages', String(status.messageCount));
  if (status.tokenStats) field('Tokens', status.tokenStats.totalTokens.toLocaleString('en-US'));
  rows.push({ label: 'Runtime', section: true });
  field('Codeep', 'v' + status.version);
  field('Platform', process.platform + ' · Node ' + process.version);
  field('Terminal', size);
  return rows;
}

export function drawReferencePanel(screen: Screen, offset: number, view: {query: string | null} | {status: StatusInfo}) {
  const {width, height} = screen.getSize();
  const help = 'query' in view;
  const x = Math.max(2, Math.floor((width - 100) / 2));
  const room = width - 2 * x;
  const column = help ? (room < 56 ? 0 : Math.min(32, Math.floor(room * 0.4))) : 13;
  const rows = help ? helpRows(view.query ?? '', room, column) : statusRows(view.status, room - column, `${width} × ${height}`);
  if (!help && height >= rows.length + 8) {
    for (let i = rows.length - 1; i > 0; i--) {
      if (rows[i].section) rows.splice(i, 0, { label: '' });
    }
  }
  const page = Math.min(height - 6, help ? 26 : Math.max(1, rows.length));
  const top = Math.floor((height - page - 6) / 2);
  const max = Math.max(0, rows.length - page);
  const first = Math.max(0, Math.min(offset, max));
  screen.showCursor(false);
  screen.write(x, top, 'CODEEP', palette.primary + style.bold);
  screen.write(x + 9, top, help ? 'Help' : 'Status', style.bold);
  if (max) {
    const range = `${first + 1}–${first + page} / ${rows.length}`;
    screen.write(x + room - range.length, top, range, palette.hint);
  }
  if (help) {
    const hint = view.query === null ? '/ Search commands and shortcuts' : '/ ' + truncateMiddle(showControlsInline(view.query), room - 3) + '█';
    screen.write(x, top + 1, hint, view.query === null ? palette.secondaryText : style.bold);
  }
  screen.write(x, top + 2, '─'.repeat(room), palette.separator);
  if (!rows.length) screen.write(x, top + 3, 'No matches. Esc clears the search.', palette.warning);
  const visible = rows.slice(first, first + page);
  if (!help && !max && room >= 68 && visible.slice(0, 5).every(row => column + stringWidth(row.value ?? '') < room - 14)) {
    drawBot(screen, x + room - 12, top + 3, 'ready');
  }
  visible.forEach(({label, value, section, stacked}, i) => {
    const y = top + 3 + i;
    screen.write(x, y, label, section ? palette.primary + style.bold : help ? style.bold : palette.secondaryText);
    if (value) screen.write(stacked ? x : x + column, y, value);
  });
  screen.write(x, top + page + 3, '─'.repeat(room), palette.separator);
  const close = help && view.query !== null ? 'Esc Clear' : 'Esc Close';
  screen.write(x, top + page + 4, (max ? '↑↓ Scroll  PgUp/PgDn  ' : '') + close, palette.hint);
  if (help) screen.write(x, top + page + 5, '/docs <command> · codeep.dev/docs', palette.secondaryText);
  return {first, max, page};
}
