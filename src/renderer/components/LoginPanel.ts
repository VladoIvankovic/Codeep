/**
 * The lines under the /login title (Codeep 4.0, phase 3, step 3.5c3b L2; the A-1 criterion of step 3.5b1): where the key of the marked provider is bound, in both
 * steps, before the key is first sent. Pure: the App draws what these return, in the role each line has (`info` teal, `warning` amber: the Izgled rule of 3.5c3).
 *
 *   Key for <name>: bound to <origin>, and requests send it only there.     a provider that takes a key (optional or not)
 *     + codeep account push also uploads it to your Codeep account          when push uploads keys from this machine (key sync on, linked: `keysSynced`)
 *       (Sync API Keys to Cloud).                                           and <origin> is the origin of the provider's built-in template (review C-2, C-4)
 *   <name> takes no key (<origin>).                                         auth `none`
 *   <the refusal>                                                           a provider /login refuses (it cannot be selected, it has no address)
 *   warning: <origin> is http:// and not on this computer: ...             an http:// origin whose host is not this computer (computed here, not a field)
 *
 * The text is wrapped at word boundaries to the room on the line. The origin is never broken across lines: it goes through safeText, and when it is wider than a
 * line it is cut in the MIDDLE ("https://ab...end.of.the.host"), so the end of the host, the part that tells a lookalike apart, stays in view (critic F10).
 */
import { charWidth, stringWidth } from '../ansi';
import { safeText } from '../../providers/index';
import { isPlainHttp, PLAIN_HTTP_WARNING } from '../../config/plainHttp';
import { templateOrigin } from '../../config/keyApproval';
import type { LoginProvider } from '../handlers';

export type NoteRole = 'info' | 'warning';
export interface NoteLine {
  readonly text: string;
  readonly role: NoteRole;
}

/** An origin is at most this long before it is cut in the middle (the address limit of config/keyOrigin.ts): safeText does not cut it at its end. */
const ORIGIN_MAX = 4096;
/** Room kept after the origin on its line for the punctuation that follows it (`,` `).` `.`). */
const AFTER_ORIGIN = 3;

/** `text` in at most `room` cells: whole when it fits, else its start, an ellipsis (one cell) and the longest end that fits; the end gets two thirds of the room. */
export function elideMiddle(text: string, room: number): string {
  if (stringWidth(text) <= room) return text;
  if (room <= 1) return '\u2026';
  const chars = Array.from(text);
  const headRoom = Math.floor((room - 1) / 3);
  let head = '';
  let used = 0;
  for (const ch of chars) {
    if (used + charWidth(ch) > headRoom) break;
    head += ch;
    used += charWidth(ch);
  }
  let tail = '';
  let tailUsed = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const w = charWidth(chars[i]);
    if (used + 1 + tailUsed + w > room) break;
    tail = chars[i] + tail;
    tailUsed += w;
  }
  return `${head}\u2026${tail}`;
}

/** `text` broken into lines of at most `room` cells at its spaces; a word wider than a line is broken where the line is full. */
export function wrapWords(text: string, room: number): string[] {
  const width = Math.max(1, room);
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    let rest = word;
    // a word that cannot fit on any line is cut into full lines first (the origin never is: it was cut to fit before)
    while (stringWidth(rest) > width) {
      if (line !== '') { lines.push(line); line = ''; }
      let piece = '';
      let used = 0;
      const chars = Array.from(rest);
      let taken = 0;
      for (const ch of chars) {
        if (used + charWidth(ch) > width) break;
        piece += ch;
        used += charWidth(ch);
        taken++;
      }
      if (taken === 0) { piece = chars[0]; taken = 1; } // a character wider than the line still makes progress
      lines.push(piece);
      rest = chars.slice(taken).join('');
    }
    if (rest === '') continue;
    const candidate = line === '' ? rest : `${line} ${rest}`;
    if (stringWidth(candidate) <= width) line = candidate;
    else { lines.push(line); line = rest; }
  }
  if (line !== '') lines.push(line);
  return lines;
}

/** The sentences under the title for the item, before wrapping, with the origin as `shown` (already cut to the room). */
function sentences(item: LoginProvider, keysSynced: boolean, shown: string | null): NoteLine[] {
  const name = safeText(item.name, 80);
  if (item.refusal !== undefined) return [{ text: safeText(item.refusal, 600), role: 'warning' }];
  if (shown === null) return [];
  const out: NoteLine[] = [];
  if (item.noApiKey === true && item.keyOptional !== true) {
    out.push({ text: `${name} takes no key (${shown}).`, role: 'info' });
  } else {
    // utils/accountSync.ts runAccountPush uploads only the key bound to the origin of the provider's built-in template: a bare id in the cloud means that origin
    const pushed = keysSynced && typeof item.keyOrigin === 'string' && item.keyOrigin === templateOrigin(item.id);
    const sync = pushed ? ' codeep account push also uploads it to your Codeep account (Sync API Keys to Cloud).' : '';
    out.push({ text: `Key for ${name}: bound to ${shown}, and requests send it only there.${sync}`, role: 'info' });
  }
  return out;
}

/**
 * The lines drawn under the title for `item`, at `room` cells: the address (or the refusal), then the http:// warning when its origin is one. Nothing for an item
 * without a `keyOrigin` field (the Telegram token's).
 */
export function loginNoteLines(item: LoginProvider, keysSynced: boolean, room: number): NoteLine[] {
  if (item.keyOrigin === undefined && item.refusal === undefined) return [];
  const origin = typeof item.keyOrigin === 'string' ? safeText(item.keyOrigin, ORIGIN_MAX) : null;
  const shown = origin === null ? null : elideMiddle(origin, Math.max(1, room - AFTER_ORIGIN));
  const lines: NoteLine[] = [];
  const parts = sentences(item, keysSynced, shown);
  // the warning goes with an address the key can reach: never under a refusal (nothing is sent), always under the address of a key, optional or not, or none
  if (item.refusal === undefined && typeof item.keyOrigin === 'string' && shown !== null && isPlainHttp(item.keyOrigin)) {
    parts.push({ text: `warning: ${shown} ${PLAIN_HTTP_WARNING}`, role: 'warning' });
  }
  for (const part of parts) for (const text of wrapWords(part.text, room)) lines.push({ text, role: part.role });
  return lines;
}
