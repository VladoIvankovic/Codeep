/**
 * The providers of the clone proof (step 3.5a, V1): the 24 built-in providers, each ONE MORE time under the id `clone-<id>` and the name `<name> (clone)`,
 * and a way to build a source from the TEXT of provider files (the synthetic providers of N8).
 *
 * A clone is the template document of a built-in provider with the `id` and the `name` changed and nothing else, read by the SAME loader (`parse`, client `cli`)
 * that reads a user's file: there is no second, trusted way in. The property the proof tests is that the CLI does not care which id a provider has: a request for
 * `clone-z.ai` is the request for `z.ai`.
 *
 * Nothing here imports vitest or a caller; src/providers/wiring/clone.ts and cloneSuite.ts use it.
 */
import { LEGACY_TEMPLATE_TEXTS } from '../__fixtures__/legacyTemplates/bundle';
import { DECLARATION_ORDER, DISPLAY_ORDER } from '../__fixtures__/legacySource';
import type { EnumerableProviderSource } from '../../config/providerRegistry';
import { parse } from '../index';
import type { ProviderConfig } from '../index';

export const CLONE_PREFIX = 'clone-';
export const CLONE_SUFFIX = ' (clone)';
export const cloneId = (id: string): string => `${CLONE_PREFIX}${id}`;
export const isCloneId = (id: string): boolean => id.startsWith(CLONE_PREFIX);
export const baseIdOf = (id: string): string => (isCloneId(id) ? id.slice(CLONE_PREFIX.length) : id);

/** The ids of the 24 built-in providers, in declaration order. */
export const BUILT_IN_IDS: readonly string[] = DECLARATION_ORDER;

/** The document of the clone of a built-in provider: its template with `id` and `name` changed, as the text a user's file would hold. */
export function cloneText(id: string): string {
  const document = JSON.parse(LEGACY_TEMPLATE_TEXTS[id]) as { providers: { id: string; name: string }[] };
  const provider = document.providers[0];
  provider.id = cloneId(id);
  provider.name = `${provider.name}${CLONE_SUFFIX}`;
  return JSON.stringify(document, null, 2);
}

export interface LoadProblem { id: string; problems: string[] }

export interface TextSource extends EnumerableProviderSource {
  /** Every provider text that did not load cleanly (an error diagnostic, a disabled provider, an id that is not the one asked for): empty for a good source. */
  readonly problems: readonly LoadProblem[];
  /** The loaded configuration by id (null when the text did not load). */
  config(id: string): ProviderConfig | null;
}

/**
 * A provider source built from the TEXT of provider files, one provider per text, in the given order: each text goes through `parse` (client `cli`) exactly as
 * the built-in templates and a user's file do. A text that does not load is NOT silently dropped from the report: `problems` names it (a clone that failed to
 * load would make "both threw the same error" look like equality).
 */
export function sourceFromTexts(
  texts: Readonly<Record<string, string>>, order?: readonly string[], display?: readonly string[], options: { allowErrors?: boolean } = {},
): TextSource {
  const loaded = new Map<string, ProviderConfig | null>();
  const problems: LoadProblem[] = [];
  for (const [id, text] of Object.entries(texts)) {
    const result = parse(text, { client: 'cli' });
    // `allowErrors`: a text that is MEANT to lose an entry (a forbidden header, N2) still loads the rest of the provider; the diagnostics are then the test's to read
    const bad: string[] = options.allowErrors ? [] : result.diagnostics.filter((d) => d.level === 'error').map((d) => `${d.path || '/'}: ${d.message}`);
    const first = result.providers[0];
    if (!result.fileValid) bad.push('the file is not valid');
    if (first === undefined) bad.push('no provider');
    else if (first.disabled !== null || first.config === null) bad.push(`disabled: ${first.disabled?.reason ?? 'no configuration'}`);
    else if (first.config.id !== id) bad.push(`the text holds the id ${first.config.id}, not ${id}`);
    if (bad.length > 0) problems.push({ id, problems: bad });
    loaded.set(id, bad.length === 0 && first?.config ? first.config : null);
  }
  const ids = [...(order ?? Object.keys(texts))];
  return {
    problems,
    config: (id) => loaded.get(id) ?? null,
    ids: () => ids,
    displayOrder: () => display ?? ids,
    get: (id) => (typeof id === 'string' && loaded.has(id) ? loaded.get(id) ?? null : null),
  };
}

/** The texts of the 24 built-in providers and of their 24 clones. */
export function builtInAndCloneTexts(): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const id of BUILT_IN_IDS) texts[id] = LEGACY_TEMPLATE_TEXTS[id];
  for (const id of BUILT_IN_IDS) texts[cloneId(id)] = cloneText(id);
  return texts;
}

/** The registry the clone proof runs on: the built-in set and 24 clones, in the built-in order, clones after. */
export function makeCloneSource(): TextSource {
  const order = [...BUILT_IN_IDS, ...BUILT_IN_IDS.map(cloneId)];
  const display = [...DISPLAY_ORDER, ...DISPLAY_ORDER.map(cloneId)];
  return sourceFromTexts(builtInAndCloneTexts(), order, display);
}
