import { showControlsInline } from '../../utils/controlChars';
import { stringWidth } from '../ansi';

export type ReviewRow = { text: string; tone: 'remove' | 'add' | 'warning' | 'detail' };
export interface ActionReview {
  label: string;
  rows: ReviewRow[];
}

// Show only the proposed tool arguments. Never read a second copy of the
// workspace file or infer a diff from a path supplied by a remote tool.
export function actionReview(tool: string, args: Record<string, unknown>, trustBearing = false): ActionReview {
  const rows: ReviewRow[] = [];
  function excerpt(value: unknown, tone: 'remove' | 'add') {
    if (typeof value !== 'string') {
      rows.push({ text: 'Preview unavailable', tone: 'warning' });
      return;
    }
    if (!value) {
      rows.push({ text: tone === 'add' ? 'New text is empty' : 'Old text is empty', tone: 'warning' });
      return;
    }
    const sample = value.slice(0, 1200).split('\n', 5);
    for (const line of sample.slice(0, 4)) rows.push({ text: showControlsInline(line), tone });
    if (sample.length > 4 || value.length > 1200) rows.push({ text: 'Preview shortened', tone: 'warning' });
  }
  let label = 'Tool request';
  switch (tool) {
    case 'edit_file':
      label = 'Replace text';
      excerpt(args.old_text, 'remove');
      excerpt(args.new_text, 'add');
      break;
    case 'write_file':
      label = 'Write file';
      rows.push({ text: 'Replaces all existing file contents.', tone: 'warning' });
      excerpt(args.content, 'add');
      break;
    case 'delete_file':
      label = 'Delete';
      rows.push({ text: 'Also removes folder contents.', tone: 'warning' });
      break;
    case 'execute_command': label = 'Run command'; break;
    case 'create_directory': label = 'Create folder'; break;
  }
  return { label: trustBearing ? 'Trust-sensitive change' : label, rows };
}

export function reviewLines(rows: ReviewRow[], width: number): ReviewRow[] {
  return rows.flatMap(({ text, tone }) => {
    const prefix = tone === 'add' ? '+ ' : tone === 'remove' ? '− ' : '! ';
    // Never split a visible escape such as \u202e across display rows.
    const parts: string[] = [];
    let line = '', used = 0;
    for (const token of text.match(/\\(?:x[0-9a-f]{2}|u[0-9a-f]{4})|[\s\S]/gu) ?? []) {
      const cells = stringWidth(token);
      if (line && used + cells > width - 4) {
        parts.push(line);
        line = '';
        used = 0;
      }
      line += token;
      used += cells;
    }
    parts.push(line);
    return parts.map((part, i) => ({
      text: '  ' + (i ? '↳ ' : prefix) + part, tone,
    }));
  });
}
