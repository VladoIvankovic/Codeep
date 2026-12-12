/**
 * The origin a 3.x key is adopted at (step 3.5b1 V6a, O11.1; step 3.6a O4): the template of the id, and for `openai`, `custom` and `ollama` the address the MIGRATION wrote
 * (its record `migratedAddresses`), never OPENAI_BASE_URL / customBaseUrl / ollamaUrl as they are now. Without a record (a file from before the migration, a lost record) those
 * three take the address 3.x would use now (the live settings through the migration's rule), never the address of the file: no id ever reads the registry (review C-1).
 * Re-pinned in step 3.6a: until then this file pinned the LIVE overrides (`openaiBaseUrl`, `customBaseUrl`, `ollamaUrl` arguments, read from the environment and the settings at
 * the moment of the adoption), which is the trap O4 closes (a process with the variable and one without would bind the key to different addresses).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from './index';
import { adoptionOriginOf } from './adoptionOrigin';
import { resetProviderSource } from './providerRegistry';
import { DECLARATION_ORDER } from '../providers/__fixtures__/legacySource';
import { clearSessionMigrationRecord } from './providerMigration';
import { LEGACY_TEMPLATE_TEXTS } from '../providers/__fixtures__/legacyTemplates/bundle';

// every test writes the configuration many times: slow on a loaded machine
vi.setConfig({ testTimeout: 120_000 });

const saved: Record<string, unknown> = {};
const KEYS = ['provider', 'protocol', 'customBaseUrl', 'ollamaUrl'] as const;
let envBefore: string | undefined;
beforeEach(() => {
  config.delete('migratedAddresses');
  for (const key of KEYS) saved[key] = config.get(key);
  envBefore = process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_BASE_URL;
});
afterEach(() => {
  resetProviderSource();
  config.delete('migratedAddresses');
  clearSessionMigrationRecord();
  for (const key of KEYS) config.set(key, saved[key] as never);
  if (envBefore === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = envBefore;
});



describe('adoptionOriginOf: the template, and the address the migration carried for openai, custom and ollama', () => {



  it('an id with no template has nothing to adopt: unknown ids, names of Object.prototype, ids that cannot be slots', () => {
    for (const id of ['', 'my-own-provider', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'z.ai ', 'Z.AI', 'a@b', 'clone-z.ai']) expect(adoptionOriginOf(id, { chatAddress: 'https://p.example' }), id).toBeNull();
    expect(adoptionOriginOf(undefined as unknown as string)).toBeNull();
    expect(adoptionOriginOf(7 as unknown as string)).toBeNull();
  });


  it('every built-in template names ONE origin for all its protocols (so which protocol 3.x used cannot change the origin)', () => {
    for (const id of DECLARATION_ORDER) {
      const origins = new Set(JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0].protocols.map((p: { baseUrl: string }) => new URL(p.baseUrl).origin));
      expect(origins.size, id).toBe(1);
    }
  });
});



