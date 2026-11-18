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
import { isPlainOrigin, isSlotId, originOf } from './keyOrigin';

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
 * address (`custom`'s template has one: http://localhost:8000). It is the origin a bare provider id of the cloud (`user_api_keys.provider`) is read as bound to
 * (SCHEMA 16.2, decision L13).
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

/** A name (of a variable or a header) as a sentence shows it: the loader checks the shape of a name, not its length, so a long one is cut. Never a value. */
export const shownName = (name: string): string => (name.length > 64 ? `${name.slice(0, 61)}...` : name);

/**
 * A provider id that can be printed inside a command a user pastes (the loader's id shape: lower-case letters, digits, `.`, `_`, `-`, at most 48 characters). An id of
 * another shape (one a test's source gave, a name like `__proto__`) is never put in a command; the sentence names the file instead.
 */
export const PASTABLE_ID = /^[a-z0-9][a-z0-9._-]{0,47}$/;

/**
 * The command that approves a triple, for a message to the user. The id and the variable are words the program has checked (an id pattern, an environment-variable
 * name pattern: neither can hold a character a shell reads). The ORIGIN is checked only to be an origin, and the URL parser lets a host hold `; $ ( ) { } , &` and
 * quotes, so an address from a file (or from an override) could turn the pasted line into another command (review C-CV1). An origin that is not plain (see
 * `isPlainOrigin`) is therefore replaced by the quoted placeholder "<address>"; `codeep keys list` shows the address, and `approve` refuses a word that is no address.
 */
export function approveCommand(id: string, origin: string, variable: string): string {
  return `codeep keys approve ${id} ${isPlainOrigin(origin) ? origin : '"<address>"'} ${variable}`;
}

/** What the program knows when a request has no key for (provider, origin): see `missingKeySentence`. */
export interface MissingKey {
  readonly providerId: string;
  /** The provider as a sentence names it (ProviderInfo.name, display-safe; step 3.5c3b L6): the prose names the provider, the id is only inside a command. */
  readonly providerName: string;
  /** The origin the request goes to, null when its address has none. */
  readonly origin: string | null;
  /** The first variable of the provider's `envKey` that is set (and not empty) but not approved for this origin (its NAME), or null. */
  readonly unapprovedVariable: string | null;
  /** An origin of this provider that HAS a stored key and is not `origin`, or null. */
  readonly otherOrigin: string | null;
}

/**
 * The one sentence for "there is no key for this (provider, origin)" (step 3.5a N4; the run error, the headless review and the notice at start all say it
 * through this function). Three cases, tested in this order, the first that holds wins:
 *   1. a variable of the provider's `envKey` is set, not empty, and not approved for this origin: the user has a key and the program is not allowed to read it for
 *      this address; the sentence names the variable, the address and the command that approves it (the explicit intent of the user comes first);
 *   2. a key is stored for ANOTHER origin of this provider (an overridden address, usually): it says which, and that /login stores one for this address;
 *   3. nothing: the sentence 3.x has always used.
 * Pure: it is given the facts. Names, addresses and commands only, never a value.
 */
export function missingKeySentence(m: MissingKey): string {
  if (m.origin !== null && m.unapprovedVariable !== null) {
    return `${shownName(m.unapprovedVariable)} is set but is not approved for ${m.origin}. Approve it with \`${approveCommand(m.providerId, m.origin, m.unapprovedVariable)}\`, or run /login to store a key for this address.`;
  }
  if (m.origin !== null && m.otherOrigin !== null) {
    return `A key is stored for ${m.providerName} at ${m.otherOrigin}, not for ${m.origin}. Run /login to store one for this address.`;
  }
  return 'API key not configured';
}
