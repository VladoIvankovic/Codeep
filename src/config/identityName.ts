/**
 * The name of a provider as the system prompt's identity sentence says it (Codeep 4.0, phase 3, step 3.5a N6). Pure.
 *
 * The sentence ("You are running on the `<model>` model via <name>.") used to take the name from a TABLE keyed by provider id inside api/index.ts: the built-in
 * providers had names there, every other id was printed raw. The name now comes from the provider's file through the registry (SCHEMA 2: `name` "is used everywhere a
 * name is shown, including the system-prompt identity line"), so a provider the user writes is called what its file calls it.
 *
 * That text goes into a PROMPT, and a file is data from anywhere (`codeep provider import`, a pasted snippet): a name with line breaks could start a new paragraph of
 * instructions. So the name is reduced to ONE line before it is put in: every control character (U+0000-U+001F, U+007F-U+009F: tab, CR, LF, NEL, escape...) and
 * every line or paragraph separator (U+2028, U+2029) becomes a space, the ends are trimmed, and at most 80 characters (code points, never half a surrogate pair)
 * are kept. It can still say whatever it likes on that one line; it can no longer end the sentence's line.
 *
 * The same holds for the MODEL id that follows it in both prompts (review F-1): a provider file may name a default model with line breaks when it has a model list
 * endpoint, and that text goes into the prompt as it stands. `identityModelFor` puts it on one line too (up to 200 characters: real ids are short, but a path-like id
 * is not cut at the length of a name). Characters that are invisible or reorder text (zero-width space, word joiner, byte order mark, left-to-right and right-to-left
 * marks and overrides, isolates) are dropped from both (review F-2); the joiners U+200C and U+200D stay, because emoji and some scripts need them.
 */

/** The longest name the sentence takes (SCHEMA 2 limits `name` to 80 characters too). */
export const IDENTITY_NAME_MAX = 80;

/** The longest model id the sentence takes. */
export const IDENTITY_MODEL_MAX = 200;

// eslint-disable-next-line no-control-regex
const LINE_BREAKERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
// Invisible or text-reordering characters that are dropped (not turned into a space): zero-width space, left-to-right and right-to-left marks, the embedding and
// override controls, the word joiner and the invisible operators, the isolates and the other format characters up to U+206F, the byte order mark, and (step 3.5b2 review A-4)
// the soft hyphen, the Arabic letter mark, the Mongolian vowel separator, the interlinear annotation characters and the tag characters. U+200C and U+200D are kept.
const INVISIBLE = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad\u061c\u180e\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

/** `text` on one line: control characters and line or paragraph separators become a space, invisible and direction characters are dropped, trimmed, at most `max` code points. */
export function oneLine(text: string, max: number = IDENTITY_NAME_MAX): string {
  const replaced = String(text).replace(LINE_BREAKERS, ' ').replace(INVISIBLE, '').trim();
  const points = Array.from(replaced);
  return points.length <= max ? replaced : points.slice(0, max).join('').trim();
}

/**
 * What the identity sentence calls the provider: the name its file gives (the registry's), one line; else the id (one line) for a provider nobody declared; else
 * "your configured provider" when there is neither. `registryName` is `providerInfo(id)?.name`.
 */
export function identityNameFor(providerId: string, registryName: string | undefined): string {
  const name = typeof registryName === 'string' ? oneLine(registryName) : '';
  if (name !== '') return name;
  const id = oneLine(String(providerId ?? ''));
  return id !== '' ? id : 'your configured provider';
}

/** The model id as the identity sentences say it: on one line, at most `IDENTITY_MODEL_MAX` characters; '' for no model (the sentence then names none). */
export function identityModelFor(model: unknown): string {
  return typeof model === 'string' ? oneLine(model, IDENTITY_MODEL_MAX) : '';
}
