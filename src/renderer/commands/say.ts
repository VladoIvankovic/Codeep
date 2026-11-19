/**
 * Where a sentence of a command is shown (Codeep 4.0, phase 3, step 3.5c4b B1, "the 72 rule").
 *
 * The status bar holds STATUS_ROOM (72) cells for a toast at 80 columns behind the --yolo badge (layout.ts); a longer toast is cut there. say() sends a sentence
 * wider than that into the chat as a system message, where it is shown whole (and loses the colour of its role: a system message has one style), and keeps a
 * narrower one a toast, in the role it is given. The width is counted in cells (ansi.ts stringWidth), never in UTF-16 units.
 *
 * It is the rule for the notify calls step 3.5c4b names (commands/loginMenu.ts and commands/providerMenu.ts) and for new ones, until 3.8. loginMenu.ts's tell()
 * stays "always the chat": the App has ONE toast slot (App.ts notify / notifyWarn), so two short sentences in a row as toasts would leave only the second one.
 * A system message is kept in the local session file and is not synced, but /compact puts it into the summary prompt it sends to the provider in use: callers
 * pass names and origins only, never a value, a key or a token.
 */
import { stringWidth } from '../ansi';
import { STATUS_ROOM } from '../layout';
import type { AppCommandContext } from '../commands';

/** A toast's role: none is the plain toast (brand colour), `warning` the amber attention role, `warningToast` the toast of errors and retries. */
export type SayRole = 'warning' | 'warningToast';

/** `text` as a toast when it is STATUS_ROOM cells or narrower, else as a system message in the chat. */
export function say(ctx: AppCommandContext, text: string, role?: SayRole): void {
  if (stringWidth(text) > STATUS_ROOM) {
    ctx.app.addMessage({ role: 'system', content: text });
    return;
  }
  if (role === undefined) ctx.app.notify(text);
  else ctx.app.notifyWarn(text, undefined, role);
}
