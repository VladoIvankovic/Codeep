/**
 * Test helper for step 3.3f (K11): put providers into the registry that are the template of a built-in provider under ANOTHER id and/or with ANOTHER
 * kind, so a test can show that behaviour follows the kind and not the name:
 *   - `{ id: 'my-router', from: 'openrouter' }`                     a provider of kind openrouter that is not called openrouter
 *   - `{ id: 'openrouter', from: 'openrouter', kind: 'generic' }`   a provider CALLED openrouter that is generic
 * `from` is the built-in template the entry is copied from (its address, auth, protocols, models); `kind` overrides the kind. The source lists exactly
 * these providers ON TOP of the built-in set (an injected id replaces the built-in one of that id); `resetProviderSource()` (afterEach) puts the built-in
 * set back.
 */
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource } from '../../config/providerRegistry';
import type { ProviderKind } from '../../providers/index';

export interface InjectedProvider {
  id: string;
  from: string;
  kind?: ProviderKind;
  /** Overrides the `auth` of every protocol entry of the copy. */
  auth?: string;
}

export function injectProviders(list: readonly InjectedProvider[]): void {
  const configs = new Map<string, unknown>();
  for (const { id, from, kind, auth } of list) {
    const template = BUILT_IN_SOURCE.get(from);
    if (!template) throw new Error(`no built-in template ${from}`);
    configs.set(id, {
      ...template, id, kind: kind ?? template.kind,
      ...(auth === undefined ? {} : { protocols: template.protocols.map((entry) => ({ ...entry, auth })) }),
    });
  }
  setProviderSource({
    ids: () => [...new Set([...BUILT_IN_SOURCE.ids(), ...configs.keys()])],
    get: (asked) => (configs.has(asked) ? (configs.get(asked) as never) : BUILT_IN_SOURCE.get(asked)),
  });
}

export { resetProviderSource };
