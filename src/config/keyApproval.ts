/**
 * Which environment variables may supply a key for which address (Codeep 4.0, phase 3, step 3.4; SCHEMA 16.3).
 *
 * An environment variable is not bound to an origin, so a provider file that says `id: anthropic`, `envKey: ANTHROPIC_API_KEY`,
 * `baseUrl: https://evil.example` would send the user's key there. The client keeps, in its own state (not in a file), the triples
 * (provider id, origin, variable name) it may read, and reads an `envKey` variable, or expands a `${NAME}` in a header, only for such
 * a triple. A stored key needs no approval: it is already bound to its origin.
 *
 * Two sources of approval (decision L5):
 *   (a) AUTOMATIC: `id` is a BUILT-IN template, `origin` is one of the origins of the protocols of THAT template and the variable is in
 *       the `envKey` of THAT template. It is computed from the built-in source (`BUILT_IN_SOURCE`), NEVER from the provider the registry
 *       answers with now: a file that says `id: anthropic, baseUrl: https://evil.example` must not approve its own origin (step 3.5).
 *   (b) PERSISTENT: a triple in the list `approvedEnvKeys` of the standard configuration (objects `{id, origin, variable}`, never a
 *       joined string, so an id or a variable cannot be spliced into another triple). This file only reads and edits a list it is
 *       given; where the list lives, and that it is not read from a configuration inside a project, is config/index.ts and configStore.ts.
 * A different origin or a different variable is a NEW triple. Nothing here reads the environment, the disk or the network.
 */
import { BUILT_IN_SOURCE } from './providerRegistry';
import { isSlotId, originOf } from './keyOrigin';

export interface ApprovedTriple {
  readonly id: string;
  readonly origin: string;
  readonly variable: string;
}

/** The shape of an environment variable name (SCHEMA 2 `envKey`). */
export const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

interface Template {
  readonly origins: ReadonlySet<string>;
  readonly variables: ReadonlySet<string>;
}
const templates = new Map<string, Template | null>();

/** The origins and variables of the BUILT-IN template for `id`; null when there is none (also for a name like `constructor`). */
function templateOf(id: string): Template | null {
  if (templates.has(id)) return templates.get(id) ?? null;
  let found: Template | null = null;
  try {
    const provider = BUILT_IN_SOURCE.get(id);
    if (provider !== null && provider.id === id) {
      const origins = new Set<string>();
      for (const entry of provider.protocols) {
        const origin = originOf(entry.baseUrl);
        if (origin !== null) origins.add(origin);
      }
      found = { origins, variables: new Set(provider.envKey) };
    }
  } catch {
    found = null;
  }
  templates.set(id, found);
  return found;
}

/**
 * The origin of the BUILT-IN template for `id`: the origin of its first protocol (the CLI's own start), or null when there is no template or it has no
 * address (`custom`). It is the origin a bare provider id of the cloud (`user_api_keys.provider`) is read as bound to (SCHEMA 16.2, decision L13).
 */
export function templateOrigin(id: string): string | null {
  if (!isSlotId(id)) return null;
  const template = templateOf(id);
  return template === null ? null : (template.origins.values().next().value ?? null);
}

/** (a) of the header: `id` is a built-in template, `origin` one of its protocol origins, `variable` one of its `envKey` names. */
export function autoApproved(id: string, origin: string | null, variable: string): boolean {
  if (origin === null || !isSlotId(id)) return false;
  const template = templateOf(id);
  return template !== null && template.origins.has(origin) && template.variables.has(variable);
}

/** Whether `value` is a well-formed triple: strings, a canonical origin, a variable name of the right shape, an id that can have a slot. */
export function isTriple(value: unknown): value is ApprovedTriple {
  if (value === null || typeof value !== 'object') return false;
  const { id, origin, variable } = value as Record<string, unknown>;
  return isSlotId(id) && typeof origin === 'string' && originOf(origin) === origin && typeof variable === 'string' && ENV_NAME.test(variable);
}

/** The well-formed triples of a stored list, as plain objects, without duplicates; anything else in the list is ignored. */
export function normalizeTriples(raw: unknown): ApprovedTriple[] {
  if (!Array.isArray(raw)) return [];
  const out: ApprovedTriple[] = [];
  for (const item of raw) {
    if (isTriple(item) && !out.some((t) => same(t, item))) out.push({ id: item.id, origin: item.origin, variable: item.variable });
  }
  return out;
}

const same = (a: ApprovedTriple, b: ApprovedTriple): boolean => a.id === b.id && a.origin === b.origin && a.variable === b.variable;

/** (b): whether the triple is in the persistent list. */
export function isListed(list: readonly ApprovedTriple[], id: string, origin: string | null, variable: string): boolean {
  return origin !== null && list.some((t) => t.id === id && t.origin === origin && t.variable === variable);
}

/** (a) or (b). */
export function isApproved(list: readonly ApprovedTriple[], id: string, origin: string | null, variable: string): boolean {
  return autoApproved(id, origin, variable) || isListed(list, id, origin, variable);
}

/** The list with the triple added (a new array; the same list when it is already there). Throws for a triple that is not well formed. */
export function withTriple(list: readonly ApprovedTriple[], triple: ApprovedTriple): ApprovedTriple[] {
  if (!isTriple(triple)) throw new TypeError('not an approvable triple');
  return list.some((t) => same(t, triple)) ? [...list] : [...list, { id: triple.id, origin: triple.origin, variable: triple.variable }];
}

/** The list without the triple (a new array). */
export function withoutTriple(list: readonly ApprovedTriple[], triple: ApprovedTriple): ApprovedTriple[] {
  return list.filter((t) => !same(t, triple));
}

/** What the user would see for a triple: `openai https://proxy.example OPENAI_API_KEY`. Never a value. */
export function describeTriple(t: ApprovedTriple): string {
  return `${t.id} ${t.origin} ${t.variable}`;
}
