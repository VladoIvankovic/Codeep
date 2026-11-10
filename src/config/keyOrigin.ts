/**
 * The origin of an address, and the slot a key is stored in (Codeep 4.0, phase 3, step 3.4; SCHEMA 16.1 and 16.2).
 *
 * A provider's key belongs to a PAIR (provider id, origin of the address the request goes to), never to the id alone: a key stored for
 * `https://api.openai.com` is not sent to `http://proxy.example.test`, and a changed address leaves the old record unused (P2).
 * This file is the one definition of "origin" and of the slot string `<id>@<origin>`. It imports nothing, so the compiled package can
 * run it in a bare directory, and it can be tested without a configuration store.
 *
 * Rules (decision L1):
 *   - WHATWG `URL`; only `http:` and `https:`; the scheme and the host in lower case; the port only when it is not the default of the
 *     scheme (80, 443); NO user name, password, path, query or fragment. `https://api.z.ai@evil.example` has the origin
 *     `https://evil.example`: a user name is not a host.
 *   - Anything else (not a string, an invalid URL, another scheme, an empty string, a string with a space or a control character
 *     anywhere in it) has NO origin: `null`, so there is no slot, no key, and nothing is sent. The URL parser silently drops tabs and
 *     line breaks inside a string and trims spaces around it; a string that needs that is not an address we can vouch for.
 *   - A trailing dot in the host (`api.z.ai.`) is a SEPARATE origin: conservative, it carries no key of `api.z.ai`.
 *   - An internationalised host is the origin the parser gives it (punycode), so `https://ÄPI.example` and `https://xn--pi-uka.example`
 *     are one origin.
 *
 * A slot is `${id}@${origin}`. An id that contains `@`, a space, a control character (C0 or C1) or an invisible/direction-changing character has no slot. The origin never contains `@`
 * (the user name is dropped and a host cannot hold one), so the FIRST `@` of a slot separates the two halves.
 */

const MAX_ADDRESS_LENGTH = 4096;
// C0 controls, space and DEL anywhere in the string.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000- \u007f]/;
// Characters that are invisible or reorder text but are not "controls" to the pattern above: the C1 controls (U+0080-U+009F, one of them starts an escape sequence in
// some terminals), zero-width and direction marks and overrides, line and paragraph separators, the word joiner, invisible operators and the byte order mark. An id
// with one of them would look like another id in `codeep keys list` and in messages (review A-2). Ids come from the registry today; provider files (3.5) can add more.
// eslint-disable-next-line no-control-regex
const INVISIBLE_IN_ID = /[\u0080-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

/** The origin of `address` (lower-case scheme `://` host, port only when not the default), or null when it has none. */
export function originOf(address: unknown): string | null {
  if (typeof address !== 'string' || address === '' || address.length > MAX_ADDRESS_LENGTH || UNSAFE.test(address)) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname === '') return null;
  // `host` is the host plus the port when the port is not the default of the scheme (the parser drops 80 for http and 443 for https)
  return `${url.protocol}//${url.host}`;
}

// The origins that are safe to PRINT inside a command a user is told to paste into a shell (review C-CV1): a host of letters, digits, `.`, `_` and `-` (an
// internationalised host is already punycode), or a bracketed IPv6 literal, and a port. The URL parser keeps `; $ ( ) { } , & ' " ~` and the backtick in a host,
// so an origin that passed `originOf` can still be a shell command; this pattern is what `approveCommand` prints and nothing else.
const PLAIN_ORIGIN = /^https?:\/\/(?:[a-z0-9_.-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/;

/** Whether `origin` (as `originOf` returns it) can be pasted into a shell command as it stands: see PLAIN_ORIGIN. */
export function isPlainOrigin(origin: unknown): boolean {
  return typeof origin === 'string' && PLAIN_ORIGIN.test(origin);
}

/** Whether `id` can be part of a slot: not empty, no `@`, no space, no control character (C0 or C1), no invisible or direction-changing character. */
export function isSlotId(id: unknown): id is string {
  return typeof id === 'string' && id !== '' && id.length <= 200 && !id.includes('@') && !UNSAFE.test(id) && !INVISIBLE_IN_ID.test(id);
}

/** The slot `<id>@<origin>`, or null when the id cannot be in one or the origin is not an origin (it must be exactly what `originOf` returns). */
export function slotOf(id: unknown, origin: unknown): string | null {
  if (!isSlotId(id) || typeof origin !== 'string' || originOf(origin) !== origin) return null;
  return `${id}@${origin}`;
}

/** The two halves of a slot, or null when the string is not a slot (the origin half must be canonical). */
export function parseSlot(slot: unknown): { id: string; origin: string } | null {
  if (typeof slot !== 'string') return null;
  const at = slot.indexOf('@');
  if (at <= 0) return null;
  const id = slot.slice(0, at);
  const origin = slot.slice(at + 1);
  return slotOf(id, origin) === slot ? { id, origin } : null;
}

/** The provider id of a slot, or of an old-style index entry (a bare id). Whatever is before the first `@`. */
export function idOfSlot(entry: string): string {
  const at = entry.indexOf('@');
  return at < 0 ? entry : entry.slice(0, at);
}
