/**
 * Step 3.6a O11: the corpora of 3.3a-3.4 recorded cells with the three address overrides of 3.x (`ollamaUrl`, `customBaseUrl`, `OPENAI_BASE_URL`) under the built-in source. Since
 * step 3.6a the request path does not read them (config/index.ts `resolveBaseUrl`); a 3.x user who had them is MIGRATED once (config/providerMigration.ts), and from then on the
 * addresses are in providers.json. So a cell that sets one of them is run the way that user runs: through the migration and the reload. The registry becomes the source a migrated
 * providers.json gives, and the record and the approvals the migration writes go into the harness's own configuration (its `config.set`). A cell without an override keeps the
 * built-in set. Only production functions are used (migrationInputs, migratedElements, sourceOfElements, migrationApprovals): the harness adds no rule of its own.
 *
 * `addressCell` is the other half: a LATER change of the file (the user moved the address with `codeep provider set-url`), with no record and no approval, for the cells that move an
 * address between two loads of a key (keys corpus, `switch`).
 */
import { approveEnvKey, config } from '../../config/index';
import { sourceOfElements } from '../../config/providerFile';
import { migratedElements, migrationApprovals } from '../../config/providerMigration';
import type { AppliedAddresses, MigrationInputs } from '../../config/providerMigration';
import { migrationInputs } from '../../config/providerReload';
import { BUILT_IN_SOURCE, currentProviderSource, resetProviderSource, setProviderSource } from '../../config/providerRegistry';
import type { EnumerableProviderSource } from '../../config/providerRegistry';

const sources = new Map<string, { source: EnumerableProviderSource; applied: AppliedAddresses }>();
let ours: EnumerableProviderSource | null = null;

/** The source and the outcome of a migration of these inputs, once per distinct value (thousands of cells, a handful of values). */
function migratedFor(inputs: MigrationInputs): { source: EnumerableProviderSource; applied: AppliedAddresses } {
  const key = JSON.stringify([inputs.openaiBaseUrl ?? null, inputs.customBaseUrl ?? null, inputs.ollamaUrl ?? null]);
  let hit = sources.get(key);
  if (hit === undefined) {
    const { elements, applied } = migratedElements(inputs);
    hit = { source: sourceOfElements(elements), applied };
    sources.set(key, hit);
  }
  return hit;
}

/** Back to the built-in set when this module installed the source the registry reads (a source a harness installed itself is left alone). */
export function leaveCell(): void {
  if (ours !== null && currentProviderSource() === ours) resetProviderSource();
  ours = null;
}

/** Whether the registry reads the built-in set or a source of this module (a source a test or a harness put there itself is not replaced: retry.test.ts, the xAI variant). */
const replaceable = (): boolean => currentProviderSource() === BUILT_IN_SOURCE || (ours !== null && currentProviderSource() === ours);

/**
 * The migration of THIS cell's 3.x settings, read the way main.ts reads them (the harness's configuration and process.env): when it carries an address (or refuses one) the
 * registry is the migrated file, the record is written and the approvals of O5 are made; otherwise the built-in set stays. What was applied.
 */
export function migrateCell(): AppliedAddresses {
  const { source, applied } = migratedFor(migrationInputs(process.env));
  if (Object.keys(applied).length === 0 || !replaceable()) {
    leaveCell();
    return applied;
  }
  setProviderSource(source);
  ours = source;
  config.set('migratedAddresses', { ...applied, at: '2026-11-12T00:00:00.000Z' });
  for (const triple of migrationApprovals(applied)) approveEnvKey(triple);
  return applied;
}

/** The providers file now says what these settings say (a change the user made after the migration): the source only, no record, no approval. */
export function addressCell(): void {
  const { source, applied } = migratedFor(migrationInputs(process.env));
  if (Object.keys(applied).length === 0 || !replaceable()) {
    leaveCell();
    return;
  }
  setProviderSource(source);
  ours = source;
}
