import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadProvidersFile, parse } from '../providers/index';
import { updateProvidersFile } from '../providers/storeFs';
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';
import { BUILT_IN_SOURCE, DECLARATION_ORDER } from './providerRegistry';
import { allTemplateElements, seedElements, templateElement } from './providerSeed';

const roots: string[] = [];
afterAll(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }); });
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-seed-'));
  roots.push(dir);
  return dir;
}
const idsOf = (elements: unknown[]): string[] => elements.map((e) => (e as { id: string }).id);

describe('seedElements (O4): the templates of the keys the user has, plus the active provider, in declaration order', () => {
  it('is in DECLARATION_ORDER whatever order the ids come in, each once', () => {
    expect(idsOf(seedElements(['openai', 'z.ai', 'anthropic', 'openai'], 'kimi'))).toEqual(['z.ai', 'kimi', 'openai', 'anthropic']);
    expect(idsOf(seedElements([...DECLARATION_ORDER].reverse()))).toEqual([...DECLARATION_ORDER]);
  });

  it('always has the active provider, also when it has no key', () => {
    expect(idsOf(seedElements([], 'z.ai'))).toEqual(['z.ai']);
    expect(idsOf(seedElements(['deepseek'], 'ollama'))).toEqual(['deepseek', 'ollama']);
    expect(seedElements([], undefined)).toEqual([]);
    expect(seedElements([], '')).toEqual([]);
  });

  it('reads slots and old index entries the same way (only the id counts), and leaves out what is no template', () => {
    expect(idsOf(seedElements(['openai@https://api.openai.com', 'z.ai@https://api.z.ai', 'google'], 'anthropic'))).toEqual(['z.ai', 'openai', 'anthropic', 'google']);
    expect(seedElements(['constructor', '__proto__', 'toString', 'my-own-provider', 'hasOwnProperty@https://x.example'], 'constructor')).toEqual([]);
  });

  it('each element is the template exactly as JSON.parse reads it, and a fresh object on every call', () => {
    for (const id of DECLARATION_ORDER) {
      expect(templateElement(id)).toEqual((JSON.parse(LEGACY_TEMPLATE_TEXTS[id]) as { providers: unknown[] }).providers[0]);
    }
    expect(templateElement('constructor')).toBeUndefined();
    const first = seedElements(['z.ai']);
    (first[0] as { name: string }).name = 'changed';
    expect((seedElements(['z.ai'])[0] as { name: string }).name).not.toBe('changed');
    expect(seedElements(['z.ai'])[0]).not.toBe(seedElements(['z.ai'])[0]);
  });

  it('every template, written as a seed, loads without an error or a warning, and all 24 together are one valid file', () => {
    const all = seedElements([...DECLARATION_ORDER]);
    const parsed = parse(JSON.stringify({ schemaVersion: 1, providers: all }), { client: 'cli' });
    expect(parsed.fileValid).toBe(true);
    expect(parsed.providers.every((p) => p.disabled === null)).toBe(true);
    expect(parsed.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  });
});

describe('allTemplateElements (step 3.5b2 O4e): every built-in template, the seed of a file a command creates', () => {
  it('is all 24 templates, in DECLARATION_ORDER, each exactly as JSON.parse reads it, fresh objects on every call', () => {
    const all = allTemplateElements();
    expect(DECLARATION_ORDER).toHaveLength(24);
    expect(idsOf(all)).toEqual([...DECLARATION_ORDER]);
    for (let i = 0; i < all.length; i++) expect(all[i]).toEqual(templateElement(DECLARATION_ORDER[i]));
    (all[0] as { name: string }).name = 'changed';
    expect((allTemplateElements()[0] as { name: string }).name).not.toBe('changed');
    expect(allTemplateElements()[3]).not.toBe(allTemplateElements()[3]);
  });

  it('a file created from it by the writer gives the registry the same 24 providers as the built-in set, plus the change', () => {
    const dir = tempDir();
    const file = join(dir, 'providers.json');
    const result = updateProvidersFile(file, { kind: 'add', element: { id: 'acme', name: 'Acme', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://acme.example/v1' }] } }, { seed: allTemplateElements() });
    expect(result).toMatchObject({ ok: true, created: true });
    const loaded = loadProvidersFile(file, { client: 'cli' });
    expect(loaded.status).toBe('loaded');
    if (loaded.status !== 'loaded') return;
    expect(loaded.result.providers.map((p) => p.id)).toEqual([...DECLARATION_ORDER, 'acme']);
    expect(loaded.result.providers.every((p) => p.disabled === null)).toBe(true);
    for (let i = 0; i < DECLARATION_ORDER.length; i++) expect(loaded.result.providers[i].config).toEqual(BUILT_IN_SOURCE.get(DECLARATION_ORDER[i]));
  });

  it('seedElements is unchanged (3.6 decides how narrow its first file is): the configured ids and the active one only', () => {
    expect(idsOf(seedElements(['deepseek'], 'z.ai'))).toEqual(['z.ai', 'deepseek']);
  });
});

describe('the first write of a missing file (O4), through the real writer', () => {
  it('a first `add` keeps the providers the user already had: seed + new provider, in a file that loads', () => {
    const dir = tempDir();
    const file = join(dir, 'sub', 'providers.json');
    const seed = seedElements(['z.ai@https://api.z.ai', 'openai'], 'z.ai');
    const result = updateProvidersFile(file, {
      kind: 'add',
      element: { id: 'acme', name: 'Acme', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://acme.example/v1' }] },
    }, { seed });
    expect(result).toMatchObject({ ok: true, created: true });
    const loaded = loadProvidersFile(file, { client: 'cli' });
    expect(loaded.status).toBe('loaded');
    if (loaded.status !== 'loaded') return;
    expect(loaded.result.providers.map((p) => p.id)).toEqual(['z.ai', 'openai', 'acme']);
    expect(loaded.result.providers.every((p) => p.disabled === null)).toBe(true);
    // the seeded providers are the built-in ones, unchanged
    expect(loaded.result.providers[0].config).toEqual(BUILT_IN_SOURCE.get('z.ai'));
    expect(loaded.result.providers[1].config).toEqual(BUILT_IN_SOURCE.get('openai'));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'sub'))).toEqual(['providers.json']);
  });

  it('without the seed the writer does not create anything (a lone first provider must never replace the built-in set)', () => {
    const dir = tempDir();
    const file = join(dir, 'providers.json');
    const result = updateProvidersFile(file, { kind: 'add', element: { id: 'acme', name: 'Acme', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://acme.example/v1' }] } });
    expect(result).toMatchObject({ ok: false, code: 'no-seed' });
    expect(existsSync(file)).toBe(false);
  });
});
