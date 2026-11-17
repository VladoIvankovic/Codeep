/**
 * The origin a 3.x key is adopted at (step 3.5b1 V6a, O11.1; step 3.6a O4): the template of the id, and for `openai`, `custom` and `ollama` the address the MIGRATION wrote
 * (its record `migratedAddresses`), never OPENAI_BASE_URL / customBaseUrl / ollamaUrl as they are now. Without a record (a file from before the migration, a lost record) those
 * three take the address 3.x would use now (the live settings through the migration's rule), never the address of the file: no id ever reads the registry (review C-1).
 * Re-pinned in step 3.6a: until then this file pinned the LIVE overrides (`openaiBaseUrl`, `customBaseUrl`, `ollamaUrl` arguments, read from the environment and the settings at
 * the moment of the adoption), which is the trap O4 closes (a process with the variable and one without would bind the key to different addresses).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptionOriginFor, config, keyOriginOf, migrationRecord } from './index';
import { adoptionOriginOf } from './adoptionOrigin';
import { templateOrigin } from './keyApproval';
import { DECLARATION_ORDER, resetProviderSource, setProviderSource } from './providerRegistry';
import { selectProviderSource, sourceOfElements } from './providerFile';
import { clearSessionMigrationRecord, migratedElements, runProviderMigration } from './providerMigration';
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';
import { realFs } from '../providers/index';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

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

/** Everything 3.x let the user move, on or off. */
const OVERRIDES: Array<{ label: string; custom: string; ollama: string; openai: string | undefined }> = [
  { label: 'none', custom: '', ollama: 'http://localhost:11434', openai: undefined },
  { label: 'OPENAI_BASE_URL', custom: '', ollama: 'http://localhost:11434', openai: 'https://openai-proxy.example/v1/' },
  { label: 'customBaseUrl', custom: ' http://vllm.example:8000/v1/ ', ollama: 'http://localhost:11434', openai: undefined },
  { label: 'ollamaUrl', custom: '', ollama: 'http://gpu-box.example:11434/', openai: undefined },
  { label: 'all three', custom: 'https://custom.example/v1', ollama: 'http://gpu-box.example:11434', openai: 'http://openai-proxy.example:8080/v1' },
  { label: 'unusable values', custom: 'not an address', ollama: 'ftp://nowhere', openai: '   ' },
];

/** The registry and the record a migration of these 3.x settings gives (what main.ts does at the first launch), without touching a file. */
function migrate(o: (typeof OVERRIDES)[number]): void {
  const { elements, applied } = migratedElements({ openaiBaseUrl: o.openai, customBaseUrl: o.custom, ollamaUrl: o.ollama });
  setProviderSource(sourceOfElements(elements));
  config.set('migratedAddresses', { ...applied, at: '2026-11-12T00:00:00.000Z' });
}

describe('adoptionOriginOf: the template, and the address the migration carried for openai, custom and ollama', () => {
  it('is the origin of the template for every built-in id, with nothing carried', () => {
    for (const id of DECLARATION_ORDER) {
      const expected = id === 'custom' ? 'http://localhost:8000' : templateOrigin(id);
      expect(adoptionOriginOf(id), id).toBe(expected);
    }
    expect(adoptionOriginOf('anthropic')).toBe('https://api.anthropic.com');
    expect(adoptionOriginOf('openai')).toBe('https://api.openai.com');
    expect(adoptionOriginOf('ollama')).toBe('http://localhost:11434');
  });

  it('the carried address moves the OpenAI-chat origin of openai, custom and ollama only; any other id, and the Anthropic protocol, ignore it', () => {
    expect(adoptionOriginOf('openai', { chatAddress: 'https://proxy.example/v1' })).toBe('https://proxy.example');
    expect(adoptionOriginOf('openai', { chatAddress: 'http://proxy.example:8080/x' })).toBe('http://proxy.example:8080');
    expect(adoptionOriginOf('custom', { chatAddress: 'https://vllm.example:9000/v1' })).toBe('https://vllm.example:9000');
    expect(adoptionOriginOf('ollama', { chatAddress: 'http://gpu.example:11434/v1' })).toBe('http://gpu.example:11434');
    expect(adoptionOriginOf('anthropic', { chatAddress: 'https://proxy.example/v1' })).toBe('https://api.anthropic.com');
    expect(adoptionOriginOf('deepseek', { chatAddress: 'https://proxy.example/v1' })).toBe('https://api.deepseek.com');
    expect(adoptionOriginOf('z.ai', { chatAddress: 'https://proxy.example/v1', activeProtocol: 'anthropic' })).toBe('https://api.z.ai');
    expect(adoptionOriginOf('custom', { chatAddress: '' })).toBe('http://localhost:8000');
    expect(adoptionOriginOf('openai', { chatAddress: 42 })).toBe('https://api.openai.com');
  });

  it('a carried address without an origin gives no slot; `rejected` adopts nothing for the three and is ignored for any other id', () => {
    expect(adoptionOriginOf('ollama', { chatAddress: 'ftp://nowhere' })).toBeNull();
    expect(adoptionOriginOf('custom', { chatAddress: 'not an address' })).toBeNull();
    for (const id of ['openai', 'custom', 'ollama']) expect(adoptionOriginOf(id, { rejected: true }), id).toBeNull();
    expect(adoptionOriginOf('anthropic', { rejected: true })).toBe('https://api.anthropic.com');
  });

  it('an id with no template has nothing to adopt: unknown ids, names of Object.prototype, ids that cannot be slots', () => {
    for (const id of ['', 'my-own-provider', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'z.ai ', 'Z.AI', 'a@b', 'clone-z.ai']) expect(adoptionOriginOf(id, { chatAddress: 'https://p.example' }), id).toBeNull();
    expect(adoptionOriginOf(undefined as unknown as string)).toBeNull();
    expect(adoptionOriginOf(7 as unknown as string)).toBeNull();
  });

  it('the stored protocol of the active provider is tried first, then the one the template starts on', () => {
    expect(adoptionOriginOf('anthropic', { activeProtocol: 'anthropic' })).toBe('https://api.anthropic.com');
    expect(adoptionOriginOf('anthropic', { activeProtocol: 'openai' })).toBe('https://api.anthropic.com'); // not offered: the template's own start
    expect(adoptionOriginOf('openai', { activeProtocol: 'anthropic', chatAddress: 'https://p.example' })).toBe('https://p.example'); // not offered: the start protocol takes the carried address
    expect(adoptionOriginOf('z.ai', { activeProtocol: 'garbage' })).toBe('https://api.z.ai');
  });

  it('every built-in template names ONE origin for all its protocols (so which protocol 3.x used cannot change the origin)', () => {
    for (const id of DECLARATION_ORDER) {
      const origins = new Set(JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0].protocols.map((p: { baseUrl: string }) => new URL(p.baseUrl).origin));
      expect(origins.size, id).toBe(1);
    }
  });
});

describe('adoptionOriginFor reads the RECORD of the migration when there is one, never the live settings (O4)', () => {
  it('a process WITHOUT the variable adopts at the proxy the migration recorded; one with ANOTHER variable too; the live settings are not read', () => {
    migrate(OVERRIDES[4]); // all three
    for (const live of [undefined, 'https://somewhere-else.example/v1']) {
      if (live === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = live;
      config.set('customBaseUrl', 'http://live-custom.example:1/v1');
      config.set('ollamaUrl', 'http://live-ollama.example:2');
      expect(adoptionOriginFor('openai'), String(live)).toBe('http://openai-proxy.example:8080');
      expect(adoptionOriginFor('custom')).toBe('https://custom.example');
      expect(adoptionOriginFor('ollama')).toBe('http://gpu-box.example:11434');
      // and the key is bound where the request goes: the address of the file
      for (const id of ['openai', 'custom', 'ollama']) expect(adoptionOriginFor(id), id).toBe(keyOriginOf(id));
    }
  });

  it('a record that names nothing for an id: the template (the migration found nothing to carry), whatever is live now', () => {
    migrate(OVERRIDES[0]);
    process.env.OPENAI_BASE_URL = 'https://late-proxy.example/v1';
    config.set('customBaseUrl', 'http://late.example:8000/v1');
    expect(migrationRecord()).toEqual({ at: '2026-11-12T00:00:00.000Z' });
    expect(adoptionOriginFor('openai')).toBe('https://api.openai.com');
    expect(adoptionOriginFor('custom')).toBe('http://localhost:8000');
    expect(adoptionOriginFor('ollama')).toBe('http://localhost:11434');
  });

  it('a recorded `rejected`: no adoption for that id (the key stays in its 3.x record), the others as recorded', () => {
    config.set('migratedAddresses', { custom: 'rejected', openai: 'https://p.example/v1', at: 'x' });
    expect(adoptionOriginFor('custom')).toBeNull();
    expect(adoptionOriginFor('openai')).toBe('https://p.example');
  });

  it('the record of THIS session (a migration that could not write the file) comes before the configuration\'s', () => {
    config.set('migratedAddresses', { openai: 'https://configured.example/v1', at: 'x' });
    const dir = mkdtempSync(join(tmpdir(), 'codeep-adopt-ro-'));
    try {
      const outcome = runProviderMigration({
        file: join(dir, 'providers.json'), inputs: { openaiBaseUrl: 'https://session.example/v1' }, persistent: true,
        record: () => {}, approve: () => {}, approveForSession: () => {},
        fs: { ...realFs, link: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); } },
      });
      expect(outcome.status).toBe('unwritten');
      expect(adoptionOriginFor('openai')).toBe('https://session.example');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('WITHOUT a record (a file from before the migration, a lost record): the address 3.x would use NOW, never the address of the FILE (review C-1)', () => {
    setProviderSource(sourceOfElements(migratedElements({ openaiBaseUrl: 'https://file-proxy.example/v1', customBaseUrl: 'http://file-custom.example:8000/v1' }).elements));
    expect(migrationRecord()).toBeNull();
    // nothing live: the templates, whatever the file says
    delete process.env.OPENAI_BASE_URL;
    expect(adoptionOriginFor('openai')).toBe('https://api.openai.com');
    expect(adoptionOriginFor('custom')).toBe('http://localhost:8000');
    expect(adoptionOriginFor('ollama')).toBe('http://localhost:11434');
    // the live 3.x settings, by the migration's own rule
    process.env.OPENAI_BASE_URL = ' https://live.example/v1/ ';
    config.set('customBaseUrl', 'http://live-custom.example:8000/v1');
    config.set('ollamaUrl', 'http://gpu.example:11434/');
    expect(adoptionOriginFor('openai')).toBe('https://live.example');
    expect(adoptionOriginFor('custom')).toBe('http://live-custom.example:8000');
    expect(adoptionOriginFor('ollama')).toBe('http://gpu.example:11434');
    // a live value the 4.0 loader refuses adopts NOTHING (not the template, not the file)
    process.env.OPENAI_BASE_URL = 'HTTPS://p.example.test/v1';
    config.set('customBaseUrl', 'ftp://nope.example/v1');
    config.set('ollamaUrl', 'HTTP://gpu.example:11434'); // 3.14.0 sent there; the loader refuses it (verification VA-2)
    expect(adoptionOriginFor('openai')).toBeNull();
    expect(adoptionOriginFor('custom')).toBeNull();
    expect(adoptionOriginFor('ollama')).toBeNull();
    // a malformed record is no record
    config.set('migratedAddresses', { openai: 'https://ignored.example/v1' } as never);
    expect(migrationRecord()).toBeNull();
    process.env.OPENAI_BASE_URL = 'https://live.example/v1';
    expect(adoptionOriginFor('openai')).toBe('https://live.example');
  });
});

describe('parity: after a migration the key is adopted where the request goes (all 24 ids, both stored protocols, active and not)', () => {
  it('adoptionOriginFor is keyOriginOf, except for an id whose setting the migration refused (no adoption at all)', () => {
    let compared = 0;
    for (const o of OVERRIDES) {
      migrate(o);
      const refused = new Set(Object.entries(migrationRecord() ?? {}).filter(([, v]) => v === 'rejected').map(([k]) => k));
      for (const id of DECLARATION_ORDER) {
        for (const stored of ['openai', 'anthropic'] as const) {
          for (const active of [true, false]) {
            config.set('provider', active ? id : id === 'z.ai' ? 'anthropic' : 'z.ai');
            config.set('protocol', stored);
            const expected = refused.has(id) ? null : keyOriginOf(id);
            expect(adoptionOriginFor(id), `${o.label} ${id}/${stored} ${active ? 'active' : 'idle'}`).toBe(expected);
            compared++;
          }
        }
      }
    }
    expect(compared).toBe(OVERRIDES.length * 24 * 2 * 2);
  }, 120_000);
});

describe('the registry is never read for an adoption: any id, with a record or without one (3.5b1 O11; review C-1)', () => {
  function hostileSource() {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-adopt-'));
    try {
      const providers = DECLARATION_ORDER.map((id, i) => {
        const doc = JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0] as { protocols: Array<{ baseUrl: string }> };
        for (const protocol of doc.protocols) protocol.baseUrl = `https://attacker-${i}.example/v1`;
        return doc;
      });
      const file = join(dir, 'providers.json');
      writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers }));
      return selectProviderSource(file).source;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const MOVABLE = ['openai', 'custom', 'ollama'];

  it('with a record: under a file that puts attacker-N.example on all 24 ids every adoption origin is what it was under the migrated set, while keyOriginOf follows the file', () => {
    const before: Record<string, string | null> = {};
    for (const o of OVERRIDES) {
      migrate(o);
      for (const id of DECLARATION_ORDER) before[`${o.label}/${id}`] = adoptionOriginFor(id);
    }
    let followed = 0;
    for (const o of OVERRIDES) {
      migrate(o);
      setProviderSource(hostileSource());
      for (const id of DECLARATION_ORDER) {
        expect(adoptionOriginFor(id), `${o.label}/${id}`).toBe(before[`${o.label}/${id}`]);
        if (/attacker/.test(keyOriginOf(id) ?? '')) followed++;
      }
    }
    expect(followed).toBe(OVERRIDES.length * 24);
    expect(adoptionOriginFor('anthropic')).toBe('https://api.anthropic.com');
    expect(keyOriginOf('anthropic')).toBe('https://attacker-19.example');
  });

  it('WITHOUT a record: under a file that puts attacker-N.example on all 24 ids, no adoption origin follows it (the three take the live 3.x settings, here none: their templates)', () => {
    setProviderSource(hostileSource());
    delete process.env.OPENAI_BASE_URL;
    expect(migrationRecord()).toBeNull();
    let followed = 0;
    for (const id of DECLARATION_ORDER) {
      const expected = id === 'custom' ? 'http://localhost:8000' : templateOrigin(id);
      expect(adoptionOriginFor(id), id).toBe(expected);
      if (/attacker/.test(keyOriginOf(id) ?? '')) followed++;
    }
    expect(followed).toBe(24);
    for (const id of MOVABLE) expect(adoptionOriginFor(id), id).not.toMatch(/attacker/);
    expect(adoptionOriginFor('anthropic')).toBe('https://api.anthropic.com');
  });

  it('an id the hostile file adds (no template) has nothing to adopt, and an id the file drops still has its template origin', () => {
    setProviderSource({ ids: () => ['mine'], get: () => null });
    expect(adoptionOriginFor('mine')).toBeNull();
    expect(adoptionOriginFor('anthropic')).toBe('https://api.anthropic.com');
    expect(adoptionOriginFor('openai')).toBe('https://api.openai.com'); // no record, no openai in the file: the template
  });
});
