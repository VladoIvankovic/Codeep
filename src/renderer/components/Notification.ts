import { showControlsInline } from '../../utils/controlChars';
import { stringWidth } from '../ansi';
import { truncateNotification, wrapCells } from '../layout';

export interface Notice {
  title: string;
  lines: string[];
  hint: string;
}

// Keep provider-specific recovery instructions intact. Only supplement
// generic failures that do not already explain what to do.
function recovery(message: string): string {
  switch (message.toLowerCase()) {
    case 'api key not configured': return 'Check /provider, then use /login.';
    case 'fetch failed':
    case 'connection refused': return 'Check network and /provider URL.';
    case 'api rate limit exceeded': return 'Wait before trying again.';
    default: return '';
  }
}

export function expandedNotice(raw: string, warning: boolean, width: number, rows: number, statusRoom: number): Notice | null {
  if (!raw || rows < 3) return null;
  const text = showControlsInline(raw);
  const error = warning && /^(?:Agent error|Error): /i.exec(text);
  if (!error && stringWidth(text) <= statusRoom) return null;
  const body = error ? text.slice(error[0].length) : text;
  const title = error ? error[0].slice(0, -2) : warning ? 'Warning' : 'Notice';
  const hint = error ? recovery(body) : '';
  const limit = rows - 1 - Number(!!hint);
  const room = width - 5;
  const lines: string[] = [];
  let line = '';
  for (const word of body.split(' ')) {
    if (!word) continue;
    if (line && stringWidth(line + ' ' + word) > room) {
      lines.push(line);
      line = '';
    }
    const parts = wrapCells(word, room);
    line += (line ? ' ' : '') + parts[0];
    for (const part of parts.slice(1)) {
      lines.push(line);
      line = part;
    }
  }
  if (line) lines.push(line);
  if (lines.length > limit) {
    // Preserve the end of long provider messages, where recovery commands live.
    const last = lines[lines.length - 1];
    lines.splice(limit - 1, lines.length, '… ' + truncateNotification(last, room - 2));
  }
  return { title, lines, hint };
}
