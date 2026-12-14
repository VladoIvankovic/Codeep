/**
 * Welcome-screen formatter.
 *
 * Pure function extracted from `App.ts` so the welcome banner's colour
 * rules can be unit-tested without instantiating the full renderer.
 * Called once per render for messages whose `role` is `'welcome'`.
 */
import { elideMiddle, stringWidth, style } from '../ansi';
import { palette } from '../palette';
import { PRIMARY_COLOR } from './uiConstants';

export interface FormattedLine {
  text: string;
  style: string;
  raw?: boolean;
}

/**
 * Format the welcome message body into coloured terminal lines.
 *
 * The body is a small DSL of line shapes:
 *   - `Codeep vX.X.X  ·  Provider  ·  Model` — version header
 *   - `  Project <path>`                     — project label
 *   - `  Access <read · write>`              — access label
 *   - `  Mode <mode>`                        — mode label
 *   - lines containing `⚠`                   — amber warning
 *   - lines containing `/help`               — shortcuts hint
 *
 * Anything else is pushed verbatim.
 */
export function formatWelcomeMessage(content: string, width = Infinity): FormattedLine[] {
  const lines: FormattedLine[] = [];
  // Read here, per call, not at module scope: the palette can change while
  // Codeep runs (an Omarchy theme switch) and the next format must see it.
  const DIM = palette.separator;
  const LABEL = palette.label;
  const gap = width < 50 ? ' · ' : '  ·  ';
  const SEP = DIM + gap + style.reset;

  for (const line of content.split('\n')) {
    if (line.trim() === '') {
      lines.push({ text: '', style: '' });
      continue;
    }

    // Version line: "Codeep vX.X.X  ·  Provider  ·  Model"
    if (line.startsWith('Codeep ')) {
      const parts = line.split('  ·  ');
      if (stringWidth(line) > width && parts.length > 1) {
        if (stringWidth(parts.join(gap)) > width) parts[0] = parts[0].replace(/^Codeep /, '');
        const room = width - stringWidth(parts[0]) - gap.length * (parts.length - 1);
        const providerRoom = parts[2] ? Math.max(Math.floor(room / 3), room - stringWidth(parts[2])) : room;
        parts[1] = elideMiddle(parts[1], providerRoom);
        if (parts[2]) parts[2] = elideMiddle(parts[2], room - stringWidth(parts[1]));
      }
      // a missing provider or model has no separator of its own (Codeep 4: "no provider yet" before the first one)
      const colored = PRIMARY_COLOR + style.bold + (parts[0] || '') + style.reset
        + (parts.length > 1 ? SEP + palette.providerName + parts[1] + style.reset : '')
        + (parts.length > 2 ? SEP + palette.modelName + parts[2] + style.reset : '');
      lines.push({ text: colored, style: '', raw: true });
      continue;
    }

    // Project line
    if (/^\s+Project\s/.test(line)) {
      const value = line.replace(/^\s+Project\s+/, '');
      lines.push({ text: LABEL + '  Project  ' + style.reset + palette.path + elideMiddle(value, width - 11) + style.reset, style: '', raw: true });
      continue;
    }

    // Access line
    if (/^\s+Access\s/.test(line)) {
      const value = line.replace(/^\s+Access\s+/, '');
      const parts = value.split('  ·  ');
      if (width < 50 && parts[1] === '/grant to enable Agent') parts[1] = '/grant for Agent';
      const accessColored = palette.success + style.bold + (parts[0] || '') + style.reset;
      const rest = parts.slice(1).map(p => palette.successDetail + p + style.reset).join(SEP);
      lines.push({ text: LABEL + '  Access   ' + style.reset + accessColored + (rest ? SEP + rest : ''), style: '', raw: true });
      continue;
    }

    // Mode line
    if (/^\s+Mode\s/.test(line)) {
      const value = line.replace(/^\s+Mode\s+/, '');
      const mode = stringWidth(value) > width - 11 ? value.split('  ·  ')[0] : value;
      lines.push({ text: LABEL + '  Mode     ' + style.reset + palette.secondaryText + mode + style.reset, style: '', raw: true });
      continue;
    }

    // Agent Mode warning
    if (line.includes('⚠')) {
      const warning = line.trim();
      const compact = warning === '⚠  Agent Mode ON  —  messages auto-execute as agent tasks'
        ? '⚠ Agent Mode ON · tasks run on send'
        : warning === '⚠  YOLO  —  agent actions run without asking, for this launch only'
          ? '⚠ YOLO · no approval this launch' : warning;
      const shown = stringWidth(warning) > width - 2 ? compact : warning;
      lines.push({ text: '  ' + palette.warning + shown + style.reset, style: '', raw: true });
      continue;
    }

    // Shortcuts line
    if (line.includes('/help')) {
      const parts = line.trim().split('  ·  ');
      const colored = parts.map(p => palette.hint + p.trim() + style.reset).join(DIM + '  ·  ' + style.reset);
      lines.push({ text: '  ' + colored, style: '', raw: true });
      continue;
    }

    lines.push({ text: line, style: '' });
  }

  lines.push({ text: '', style: '' });
  return lines;
}
