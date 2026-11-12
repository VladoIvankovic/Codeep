/**
 * The providers a providers.json starts from when it is created (Codeep 4.0, phase 3, step 3.5b1 O4; SCHEMA 1 "Missing file").
 *
 * While the file does not exist the CLI runs on the 24 built-in templates. If the first thing anyone writes were `add`, the new file would hold ONE provider and the other 23
 * would vanish for that user: so the writer (src/providers/storeFs.ts) creates a missing file only from a SEED, and this is the seed: the template of every provider the user has a key
 * for, plus the active provider, in the order the catalogue declares them (`DECLARATION_ORDER`). Pure: the arguments are the facts, nothing here reads the configuration or the disk.
 *
 * Step 3.6 (the migration of a 3.x user) calls this at the first start and adds what it knows on top: the addresses of the overrides in use and their approvals.
 *
 * Step 3.5b2 (`codeep provider add|import|remove|set-url`, the first commands that write the file) does NOT start the file from `seedElements`: measured in 3.5b1 (review C-CV5),
 * "the keys the user has plus the active provider" shrinks the registry of a user from 24 providers to 2, and a provider that worked through an environment variable (deepseek with
 * DEEPSEEK_API_KEY set) vanishes. The commands start it from `allTemplateElements()`: every built-in template, which is also what 3.6 will write for every existing user.
 * `seedElements` stays for 3.6 to decide how narrow its first file should be.
 */
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';
import { idOfSlot } from './keyOrigin';
import { DECLARATION_ORDER } from './providerRegistry';

/** A fresh copy of the template element of a built-in id, as JSON.parse gives it (the element of `providers`, not the document). */
export function templateElement(id: string): unknown {
  const text = Object.prototype.hasOwnProperty.call(LEGACY_TEMPLATE_TEXTS, id) ? LEGACY_TEMPLATE_TEXTS[id] : undefined;
  if (text === undefined) return undefined;
  return (JSON.parse(text) as { providers: unknown[] }).providers[0];
}

/**
 * The raw elements to start a new providers.json from: the templates of `configuredIds` (the providers that have a stored key; an entry may also be a slot `<id>@<origin>`, only
 * the id counts) and of `activeId`, each once, in `DECLARATION_ORDER`. An id that is not a built-in template (a name like `constructor` included) is left out. Every call gives fresh objects.
 */
export function seedElements(configuredIds: readonly string[], activeId?: string): unknown[] {
  const wanted = new Set<string>();
  for (const entry of configuredIds) if (typeof entry === 'string') wanted.add(idOfSlot(entry));
  if (typeof activeId === 'string' && activeId !== '') wanted.add(activeId);
  const out: unknown[] = [];
  for (const id of DECLARATION_ORDER) {
    if (!wanted.has(id)) continue;
    const element = templateElement(id);
    if (element !== undefined) out.push(element);
  }
  return out;
}

/**
 * The raw elements of EVERY built-in template, in `DECLARATION_ORDER` (24 today): what a providers.json that a command creates starts from (step 3.5b2 O4e). Pure; every call gives
 * fresh objects. With this file the registry offers the same providers as the built-in set it replaces; only the order of the pickers changes (the file has no `displayOrder`).
 */
export function allTemplateElements(): unknown[] {
  const out: unknown[] = [];
  for (const id of DECLARATION_ORDER) {
    const element = templateElement(id);
    if (element !== undefined) out.push(element);
  }
  return out;
}
