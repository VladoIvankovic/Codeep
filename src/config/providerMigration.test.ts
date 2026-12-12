/**
 * The move of a Codeep 3.x setup to Codeep 4 (config/providerMigration.ts): only Ollama and the custom endpoint come along, each only when the 3.x setup used it.
 * Nothing here touches the configuration or a key store; the runner tests write into a temporary folder.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../providers/index';
import {
  CODEEP3_NOTICE, createdNotice, elementIds, isCodeep3Setup, migratedElements, migrationApprovals, REJECTED, runProviderMigration, wouldApply,
} from './providerMigration';
import type { MigrationDeps, MigrationInputs } from './providerMigration';
import { STARTER_IDS, starterConfig, templateElement } from './providerSeed';

type Entry = { protocol: string; baseUrl: string };
const chatOf = (element: unknown): string => (element as { protocols: Entry[] }).protocols.find((e) => e.protocol === 'openai-chat')!.baseUrl;
const ids = (inputs: MigrationInputs): string[] => elementIds(migratedElements(inputs).elements);
const V3_DEFAULTS = { customBaseUrl: '', ollamaUrl: 'http://localhost:11434' };

describe('what comes along from Codeep 3', () => {
  it('a fresh Codeep 4 configuration (no saved provider, the default settings) carries nothing and is not a Codeep 3 setup', () => {
    const inputs = { ...V3_DEFAULTS, provider: '' };
    expect(ids(inputs)).toEqual([]);
    expect(isCodeep3Setup(inputs)).toBe(false);
  });

  it('a Codeep 3 user of a hosted provider (z.ai, the 3.x default) carries nothing: every other provider is left behind on purpose', () => {
    const inputs = { ...V3_DEFAULTS, provider: 'z.ai' };
    expect(ids(inputs)).toEqual([]);
    expect(isCodeep3Setup(inputs)).toBe(true);
  });

  it('OPENAI_BASE_URL alone carries nothing (openai is not carried any more)', () => {
    expect(ids({ ...V3_DEFAULTS, provider: 'openai', openaiBaseUrl: 'https://proxy.example/v1' })).toEqual([]);
  });

  it('the chosen provider ollama comes along at its default address', () => {
    const { elements, applied } = migratedElements({ ...V3_DEFAULTS, provider: 'ollama' });
    expect(elementIds(elements)).toEqual(['ollama']);
    expect(chatOf(elements[0])).toBe('http://localhost:11434/v1');
    expect(applied).toEqual({});
  });

  it('an ollamaUrl of its own brings ollama along with that address + /v1, even when another provider was chosen', () => {
    const { elements, applied } = migratedElements({ ...V3_DEFAULTS, provider: 'z.ai', ollamaUrl: 'http://box:11434/' });
    expect(elementIds(elements)).toEqual(['ollama']);
    expect(chatOf(elements[0])).toBe('http://box:11434/v1');
    expect(applied).toEqual({ ollama: 'http://box:11434/v1' });
  });

  it('a customBaseUrl brings custom along, trimmed and without a trailing slash; both come in the order ollama, custom', () => {
    const { elements, applied } = migratedElements({ provider: 'custom', customBaseUrl: '  http://gpu:8000/v1/ ', ollamaUrl: 'http://box:11434' });
    expect(elementIds(elements)).toEqual(['ollama', 'custom']);
    expect(chatOf(elements[1])).toBe('http://gpu:8000/v1');
    expect(applied).toEqual({ ollama: 'http://box:11434/v1', custom: 'http://gpu:8000/v1' });
  });

  it('an address the loader refuses is not written: custom keeps the starter address and the outcome says rejected', () => {
    const { elements, applied } = migratedElements({ ...V3_DEFAULTS, provider: 'custom', customBaseUrl: 'not an address' });
    expect(elementIds(elements)).toEqual(['custom']);
    expect(chatOf(elements[0])).toBe(chatOf(templateElement('custom')));
    expect(applied).toEqual({ custom: REJECTED });
    expect(wouldApply('custom', { customBaseUrl: 'not an address' })).toBe(REJECTED);
  });

  it('a migrated file is a file the loader takes, with usable providers and no error', () => {
    const { elements } = migratedElements({ provider: 'custom', customBaseUrl: 'http://gpu:8000/v1', ollamaUrl: 'http://box:11434' });
    const result = parse(JSON.stringify({ schemaVersion: 1, providers: elements }), { client: 'cli' });
    expect(result.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    expect(result.providers.map((p) => p.config?.id)).toEqual(['ollama', 'custom']);
  });

  it('nothing carried reads an environment variable, so nothing is approved', () => {
    expect(migrationApprovals({ custom: 'http://gpu:8000/v1', ollama: 'http://box:11434/v1' })).toEqual([]);
  });
});

describe('the starters', () => {
  it('are ollama and custom only, each a usable provider, fresh on every call', () => {
    expect([...STARTER_IDS]).toEqual(['ollama', 'custom']);
    for (const id of STARTER_IDS) expect(starterConfig(id)?.id).toBe(id);
    expect(templateElement('z.ai')).toBeUndefined();
    expect(templateElement('constructor')).toBeUndefined();
    const a = templateElement('ollama') as { name: string };
    a.name = 'changed';
    expect((templateElement('ollama') as { name: string }).name).toBe('Ollama (local)');
  });
});

describe('the notices', () => {
  it('the created notice names the carried providers and the settings, never more', () => {
    expect(createdNotice('/h/.codeep/providers.json', { ollama: 'http://box:11434/v1' }, ['ollama']))
      .toBe('Codeep 4 created /h/.codeep/providers.json with your Codeep 3 provider ollama (ollamaUrl → ollama (http://box:11434)).');
  });

  it('the Codeep 3 notice says providers are now the user\'s, where to start, and how to stay on 3', () => {
    expect(CODEEP3_NOTICE).toContain('/provider add');
    expect(CODEEP3_NOTICE).toContain('https://codeep.dev/docs/providers/');
    expect(CODEEP3_NOTICE).toContain('npm install -g codeep@3');
  });
});

describe('the runner', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'codeep-mig-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const deps = (inputs: MigrationInputs): MigrationDeps => ({
    file: join(dir, 'providers.json'), inputs, persistent: true, record: () => {}, approve: () => {}, approveForSession: () => {},
  });

  it('with nothing to carry: writes no file and says whether it was a Codeep 3 setup', () => {
    expect(runProviderMigration(deps({ ...V3_DEFAULTS, provider: 'z.ai' }))).toEqual({ status: 'empty', codeep3: true, notice: null });
    expect(runProviderMigration(deps({ ...V3_DEFAULTS, provider: '' }))).toEqual({ status: 'empty', codeep3: false, notice: null });
    expect(existsSync(join(dir, 'providers.json'))).toBe(false);
  });

  it('with a custom endpoint: creates the file with that one entry', () => {
    const outcome = runProviderMigration(deps({ ...V3_DEFAULTS, provider: 'custom', customBaseUrl: 'http://gpu:8000/v1' }));
    expect(outcome.status).toBe('created');
    const file = JSON.parse(readFileSync(join(dir, 'providers.json'), 'utf8')) as { providers: Array<{ id: string }> };
    expect(file.providers.map((p) => p.id)).toEqual(['custom']);
  });
});
