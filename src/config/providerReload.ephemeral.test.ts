/**
 * A throw-away configuration (configStore.ts `ephemeral`: the settings folder cannot be written) holds the DEFAULTS, not the user's customBaseUrl and ollamaUrl. The migration the
 * program runs (providerReload.ts `migrateProviders`, through `migrationDeps`) must then write NO providers.json: a file written from the defaults would freeze the wrong addresses
 * for good, since no later launch migrates over an existing file (review C-CV2 of step 3.6a). This session uses the providers from memory; the next launch migrates.
 * The store kind is the one thing faked here (the real store of the worker is an `override` one); every file lives in a mkdtemp folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const kind = vi.hoisted(() => ({ value: 'ephemeral' as 'ephemeral' | 'override' }));
vi.mock('./configStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('./configStore')>();
  return { ...real, configStoreKind: () => kind.value };
});

import { config } from './index';
import { migrateProviders } from './providerReload';
import { clearUnwrittenMigration } from './providerFile';
import { clearSessionMigrationRecord, EPHEMERAL_REASON } from './providerMigration';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codeep-mig-eph-'));
  config.delete('migratedAddresses');
  kind.value = 'ephemeral';
});
afterEach(() => {
  clearUnwrittenMigration();
  clearSessionMigrationRecord();
  config.delete('migratedAddresses');
  rmSync(dir, { recursive: true, force: true });
});

describe('the migration of the program in a throw-away configuration (review C-CV2)', () => {
  it('writes no file and records nothing in the configuration; with a real configuration (the control) it writes', () => {
    const file = join(dir, 'providers.json');
    // the defaults carry nothing (no custom endpoint, the default Ollama address): Codeep 4 writes no file for them
    const outcome = migrateProviders(file, {});
    expect(['unwritten', 'empty']).toContain(outcome.status);
    if (outcome.status === 'unwritten') expect(outcome.reason).toBe(EPHEMERAL_REASON);
    expect(existsSync(file)).toBe(false);
    expect(config.get('migratedAddresses')).toBeUndefined();
    clearUnwrittenMigration();
    clearSessionMigrationRecord();
    kind.value = 'override';
    const saved = config.get('customBaseUrl');
    config.set('customBaseUrl', 'http://gpu.example.test:8000/v1');
    try {
      expect(migrateProviders(file, {}).status).toBe('created');
      expect(existsSync(file)).toBe(true);
    } finally {
      config.set('customBaseUrl', saved ?? '');
    }
  });
});
