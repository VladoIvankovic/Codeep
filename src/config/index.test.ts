import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  agentOpenAIWire,
  applyProfile,
  resolveBaseUrl,
  config,
  getConfiguredProviders,
  getCurrentProvider,
  getModelsForCurrentProvider,
  hasStandardProjectMarkers,
  initializeAsProject,
  isManuallyInitializedProject,
  isProjectDirectory,
  setProvider,
  type Profile,
  describeUnsendableKey,
} from './index';
import { BUILT_IN_SOURCE, listProviders, offeredStoredProtocols, resetProviderSource, setProviderSource } from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import type { ProviderConfig } from '../providers';
import { legacyCatalogueForGolden } from './providers';
import { sourceOfElements } from './providerFile';
import { migratedElements } from './providerMigration';

/** The registry a migration of this OPENAI_BASE_URL gives (step 3.6a): the address is in the file, the variable itself is not followed. */
const migratedOpenai = (openaiBaseUrl: string): ProviderSource => sourceOfElements(migratedElements({ openaiBaseUrl }).elements);

let root: string;

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), 'codeep-cfg-'));
}

beforeEach(() => {
  root = freshDir();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('hasStandardProjectMarkers', () => {
  it('returns false for an empty directory', () => {
    expect(hasStandardProjectMarkers(root)).toBe(false);
  });

  it.each([
    'package.json',
    'pyproject.toml',
    'requirements.txt',
    'setup.py',
    'Cargo.toml',
    'go.mod',
    'composer.json',
    'pom.xml',
    'build.gradle',
  ])('returns true when %s is present', (file) => {
    writeFileSync(join(root, file), '{}');
    expect(hasStandardProjectMarkers(root)).toBe(true);
  });

  it('returns true when a .git directory is present', () => {
    mkdirSync(join(root, '.git'));
    expect(hasStandardProjectMarkers(root)).toBe(true);
  });

  it('returns false for an unrelated file', () => {
    writeFileSync(join(root, 'README.md'), 'hi');
    expect(hasStandardProjectMarkers(root)).toBe(false);
  });
});

describe('initializeAsProject', () => {
  it('creates .codeep/project.json and returns true', () => {
    expect(initializeAsProject(root)).toBe(true);
    expect(existsSync(join(root, '.codeep', 'project.json'))).toBe(true);
  });

  it('marks the folder as manually initialised', () => {
    initializeAsProject(root);
    expect(isManuallyInitializedProject(root)).toBe(true);
  });

  it('is idempotent (re-initialising keeps the marker)', () => {
    expect(initializeAsProject(root)).toBe(true);
    expect(initializeAsProject(root)).toBe(true);
    expect(isManuallyInitializedProject(root)).toBe(true);
  });

  it('writes the directory name as the project name', () => {
    initializeAsProject(root);
    const data = JSON.parse(
      require('fs').readFileSync(join(root, '.codeep', 'project.json'), 'utf8'),
    );
    expect(data.name).toBe(root.split('/').pop());
    expect(data.initializedAt).toBeTruthy();
    expect(data.version).toBe('1.0');
  });

  it('returns false when the directory is not writable', () => {
    // Point at a path under a non-existent root that can't be created.
    expect(initializeAsProject('/nonexistent-root-xyz/cannot/crete')).toBe(false);
  });
});

describe('isManuallyInitializedProject', () => {
  it('returns false before initialisation', () => {
    expect(isManuallyInitializedProject(root)).toBe(false);
  });

  it('returns true after initialiseAsProject', () => {
    initializeAsProject(root);
    expect(isManuallyInitializedProject(root)).toBe(true);
  });

  it('returns false if only a standard marker is present', () => {
    writeFileSync(join(root, 'package.json'), '{}');
    expect(isManuallyInitializedProject(root)).toBe(false);
  });
});

describe('isProjectDirectory', () => {
  it('returns false for an empty directory', () => {
    expect(isProjectDirectory(root)).toBe(false);
  });

  it('returns true for a manual .codeep/project.json marker', () => {
    initializeAsProject(root);
    expect(isProjectDirectory(root)).toBe(true);
  });

  it('returns true when a standard project marker is present', () => {
    writeFileSync(join(root, 'go.mod'), 'module x');
    expect(isProjectDirectory(root)).toBe(true);
  });

  it('returns true when .git is present', () => {
    mkdirSync(join(root, '.git'));
    expect(isProjectDirectory(root)).toBe(true);
  });

  it('prefers the manual marker over standard markers (both true)', () => {
    writeFileSync(join(root, 'package.json'), '{}');
    initializeAsProject(root);
    expect(isProjectDirectory(root)).toBe(true);
  });

  it('returns false for an unrelated file', () => {
    writeFileSync(join(root, 'notes.txt'), 'hi');
    expect(isProjectDirectory(root)).toBe(false);
  });
});

describe('applyProfile', () => {
  function profileWith(provider: string, model: string): Profile {
    return {
      name: 'test',
      createdAt: new Date().toISOString(),
      provider,
      model,
      protocol: 'openai',
      temperature: 0.7,
      maxTokens: 32768,
      language: 'auto',
      agentMode: 'off',
      agentConfirmation: 'dangerous',
      agentAutoCommit: false,
    };
  }

  it('migrates a retired model id the same way the startup migration does', () => {
    applyProfile(profileWith('openai', 'gpt-5.5'));
    expect(config.get('model')).toBe('gpt-5.6-sol');

    applyProfile(profileWith('qwen-api', 'qwen3-coder-flash'));
    expect(config.get('model')).toBe('qwen3.6-flash');
  });

  // The lookup is on the provider the profile names (applyProfile has set it by then), by the raw id, in one step; a model
  // named like a member of Object.prototype is no retired id (SCHEMA 21 #15: 3.x stored a function).
  it('replaces per provider and by the raw id only, and never turns a prototype name into a function', () => {
    applyProfile(profileWith('z.ai', 'glm-5.2'));
    expect(config.get('model')).toBe('glm-5.3');
    applyProfile(profileWith('z.ai-api', 'glm-5.2')); // pay-per-use still sells 5.2
    expect(config.get('model')).toBe('glm-5.2');
    applyProfile(profileWith('z.ai', 'GLM-5.2'));
    expect(config.get('model')).toBe('GLM-5.2');
    for (const model of ['constructor', '__proto__', 'toString']) {
      applyProfile(profileWith('z.ai', model));
      expect(config.get('model'), model).toBe(model);
    }
  });

  it('leaves current and dynamic model ids untouched', () => {
    applyProfile(profileWith('openai', 'gpt-5.6-terra'));
    expect(config.get('model')).toBe('gpt-5.6-terra');

    applyProfile(profileWith('openrouter', 'openai/gpt-5.5'));
    expect(config.get('model')).toBe('openai/gpt-5.5');

    applyProfile(profileWith('ollama', 'qwen3-coder-plus:latest'));
    expect(config.get('model')).toBe('qwen3-coder-plus:latest');
  });
});

describe('describeUnsendableKey', () => {
  // Found from a live run: a key with an invisible character produced
  // "Cannot convert argument to a ByteString because the character at index
  // 10…" — an index counted across `Bearer <key>`, so it pointed seven
  // characters left of the real culprit, and the message never said "key".
  // Worse, the caller retried twice more, which could not possibly help.
  it('accepts an ordinary key', () => {
    expect(describeUnsendableKey('sk-abcdef0123456789')).toBeNull();
    expect(describeUnsendableKey('')).toBeNull();
  });

  it('names the position in the key, not in the header', () => {
    // Character 4 of the key is the one at index 10 of `Bearer <key>`.
    const problem = describeUnsendableKey('abc​def');
    expect(problem).toContain('character 4');
    expect(problem).toContain('zero-width space');
  });

  it('recognises the characters a paste actually introduces', () => {
    expect(describeUnsendableKey('ab cd')).toContain('non-breaking space');
    expect(describeUnsendableKey('ab’cd')).toContain('curly quote');
    expect(describeUnsendableKey('ab“cd')).toContain('curly double quote');
  });

  it('falls back to a code point for anything else', () => {
    expect(describeUnsendableKey('abc中')).toContain('U+4E2D');
  });

  // The description exists to be shown to someone. It must never contain the
  // key it is describing.
  it('never reproduces the key', () => {
    const secret = 'sk-supersecret​value';
    const problem = describeUnsendableKey(secret)!;
    expect(problem).not.toContain('supersecret');
    expect(problem).not.toContain(secret);
  });
});

describe('fresh-install defaults', () => {
  /// The default model stayed `glm-5.2` after Z.AI's catalogue default moved to
  /// `glm-5.3`, so every new install started a flagship behind the website —
  /// and nothing failed, because 5.2 still works. Tie the pair to the catalogue.
  it("start on the default provider's own default model", async () => {
    const { DEFAULT_PROVIDER, DEFAULT_MODEL } = await import('./index');
    const { PROVIDERS } = await import('./providers');
    const provider = PROVIDERS[DEFAULT_PROVIDER];
    expect(provider, `default provider ${DEFAULT_PROVIDER} is not in PROVIDERS`).toBeTruthy();
    expect(provider.models.map(m => m.id)).toContain(DEFAULT_MODEL);
    expect(DEFAULT_MODEL).toBe(provider.defaultModel);
  });
});

describe('telegramNoticeAfter', () => {
  const originalDir = process.env.CODEEP_CONFIG_DIR;
  const dirs: string[] = [];

  afterEach(() => {
    process.env.CODEEP_CONFIG_DIR = originalDir;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    vi.resetModules();
  });

  /** config/index.ts loaded fresh over a config.json holding `stored`. */
  async function loadWith(stored: Record<string, unknown> | null) {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-notice-'));
    dirs.push(dir);
    if (stored) writeFileSync(join(dir, 'config.json'), JSON.stringify(stored));
    process.env.CODEEP_CONFIG_DIR = dir;
    vi.resetModules();
    const [{ config }, { validNoticeDelaySeconds }] = await Promise.all([import('./index'), import('../utils/telegramNotify')]);
    return { config, validNoticeDelaySeconds };
  }

  it('starts at a minute on a fresh install', async () => {
    const { config } = await loadWith(null);
    expect(config.get('telegramNoticeAfter')).toBe(60);
  });

  it('is added at a minute to a config written before it existed', async () => {
    const { config } = await loadWith({ migrationVersion: 4, telegramApproval: true });
    expect(config.get('telegramNoticeAfter')).toBe(60);
  });

  it('keeps a choice that was made', async () => {
    const { config } = await loadWith({ migrationVersion: 4, telegramNoticeAfter: 15 });
    expect(config.get('telegramNoticeAfter')).toBe(15);
  });

  it('loads over a stored value that is junk, and reads as a minute', async () => {
    for (const junk of ['soon', '30', 45, -1, null, true]) {
      const { config, validNoticeDelaySeconds } = await loadWith({ migrationVersion: 4, telegramNoticeAfter: junk });
      expect(validNoticeDelaySeconds(config.get('telegramNoticeAfter')), String(junk)).toBe(60);
    }
  });
});


// ---------------------------------------------------------------- who the providers are, read through the registry (step 3.3c)

describe('provider identity comes from the registry (getCurrentProvider, setProvider, getModelsForCurrentProvider, getConfiguredProviders)', () => {
  const KEYS = ['provider', 'model', 'protocol', 'configuredProviderIds'] as const;
  let saved: Record<string, unknown>;
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, config.get(k)]));
  });
  afterEach(() => {
    resetProviderSource();
    for (const k of KEYS) config.set(k, saved[k] as never);
  });

  /** The built-in providers, with these replaced or added (null = the source no longer knows the id). */
  function source(over: Record<string, Partial<ProviderConfig> | null>, order?: { ids?: string[]; display?: string[] }): ProviderSource {
    return {
      get(id) {
        if (Object.prototype.hasOwnProperty.call(over, id)) {
          const patch = over[id];
          if (patch === null) return null;
          return { ...(BUILT_IN_SOURCE.get(id) ?? bare(id)), ...patch } as ProviderConfig;
        }
        return BUILT_IN_SOURCE.get(id);
      },
      ids: () => order?.ids ?? [...BUILT_IN_SOURCE.ids!(), ...Object.keys(over).filter((id) => !BUILT_IN_SOURCE.ids!().includes(id))],
      displayOrder: () => order?.display ?? BUILT_IN_SOURCE.displayOrder!(),
    };
  }
  const bare = (id: string): ProviderConfig => ({
    id, name: id, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' }],
    quirks: {}, families: [], request: {}, models: { list: [], endpoint: null },
  } as unknown as ProviderConfig);

  describe('getCurrentProvider', () => {
    it('names the provider as the registry does, for an id the old catalogue never had', () => {
      setProviderSource(source({ 'local-x': { name: 'Local X' } }));
      config.set('provider', 'local-x');
      expect(getCurrentProvider()).toEqual({ id: 'local-x', name: 'Local X' });
      expect(config.get('provider')).toBe('local-x'); // nothing is repaired: the provider exists
    });

    it('names a built-in provider as the registry does, not as the old table does', () => {
      setProviderSource(source({ 'z.ai': { name: 'Renamed by the source' } }));
      config.set('provider', 'z.ai');
      expect(getCurrentProvider().name).toBe('Renamed by the source');
    });

    it('falls back to the FIRST DECLARED provider of the source (not the first shown), and stores it', () => {
      setProviderSource(source({ 'a-x': {}, 'b-x': {} }, { ids: ['b-x', 'a-x'], display: ['a-x', 'b-x'] }));
      config.set('provider', 'gone-provider');
      expect(getCurrentProvider()).toEqual({ id: 'b-x', name: 'b-x' });
      expect(config.get('provider')).toBe('b-x');
    });

    it('with the built-in set the fallback is z.ai, and anthropic (first shown) is not it', () => {
      for (const stored of ['gone', '', ' ', 'Z.AI']) {
        config.set('provider', stored);
        expect(getCurrentProvider(), JSON.stringify(stored)).toEqual({ id: 'z.ai', name: 'Z.AI (ZhipuAI)' });
        expect(config.get('provider')).toBe('z.ai');
      }
    });

    it('a stored name of an Object.prototype member is an unknown provider: the fallback, not "Object" (SCHEMA 21 #15)', () => {
      for (const stored of ['constructor', '__proto__', 'toString']) {
        config.set('provider', stored);
        expect(getCurrentProvider(), stored).toEqual({ id: 'z.ai', name: 'Z.AI (ZhipuAI)' });
      }
    });

    it('keeps the stored id as the name when the source has no provider at all', () => {
      setProviderSource({ get: () => null });
      config.set('provider', 'whatever');
      expect(getCurrentProvider()).toEqual({ id: 'whatever', name: 'whatever' });
    });
  });

  describe('setProvider', () => {
    it('writes the default model the registry gives, not the old table\'s', () => {
      setProviderSource(source({ 'z.ai': { defaultModel: 'injected-default' } }));
      expect(setProvider('z.ai')).toBe(true);
      expect(config.get('provider')).toBe('z.ai');
      expect(config.get('model')).toBe('injected-default');
      expect(config.get('protocol')).toBe('openai'); // the stored protocol stays the 3.x name from the old catalogue until 3.3d
    });

    it('writes the default that is NOT the first listed model (grok: grok-build-0.1) and the first visible one when there is no field', () => {
      expect(setProvider('grok')).toBe(true);
      expect(config.get('model')).toBe('grok-build-0.1');
      setProviderSource(source({ 'z.ai': { defaultModel: undefined, models: { list: [{ id: 'old', hidden: true }, { id: 'first-visible' }], endpoint: null } as never } }));
      expect(setProvider('z.ai')).toBe(true);
      expect(config.get('model')).toBe('first-visible');
    });

    it('writes the EMPTY default of custom (the store refuses undefined, 3.14.0 wrote the empty string)', () => {
      expect(setProvider('custom')).toBe(true);
      expect(config.get('provider')).toBe('custom');
      expect(config.get('model')).toBe('');
    });

    it('does not know a provider the registry does not know, though the old catalogue still lists it, and writes nothing', () => {
      config.set('provider', 'anthropic');
      config.set('model', 'before');
      setProviderSource(source({ ollama: null }));
      expect(setProvider('ollama')).toBe(false);
      expect(config.get('provider')).toBe('anthropic');
      expect(config.get('model')).toBe('before');
    });

    // Since step 3.3d setProvider asks the registry for the protocol too, so a provider the old catalogue never had is selectable
    it('a provider only the registry knows (a file provider after 3.5) is selected, on the protocol its file starts with (3.3d)', () => {
      config.set('provider', 'anthropic');
      config.set('model', 'before');
      config.set('protocol', 'anthropic');
      setProviderSource(source({ 'local-x': { name: 'Local X' } }));
      expect(setProvider('local-x')).toBe(true);
      expect([config.get('provider'), config.get('model'), config.get('protocol')]).toEqual(['local-x', '', 'openai']);
    });

    it('the stored protocol is the first one the file offers, in the stored name: anthropic first means anthropic', () => {
      const chat = { protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' };
      const claude = { protocol: 'anthropic', baseUrl: 'https://x.example.test' };
      setProviderSource(source({ 'claude-first': { name: 'C', protocols: [claude, chat] as never }, 'chat-first': { name: 'D', protocols: [chat, claude] as never } }));
      config.set('protocol', 'openai');
      expect(setProvider('claude-first')).toBe(true);
      expect(config.get('protocol')).toBe('anthropic');
      expect(setProvider('chat-first')).toBe(true);
      expect(config.get('protocol')).toBe('openai');
    });

    it('a provider that offers no protocol the CLI can store (Responses only, Gemini only, none) is refused without a half-write (3.3d)', () => {
      const base = { protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' };
      setProviderSource(source({
        'resp-only': { name: 'R', protocols: [{ ...base, protocol: 'openai-responses' }] as never },
        'gem-only': { name: 'G', protocols: [{ ...base, protocol: 'gemini' }] as never },
        'none-x': { name: 'N', protocols: [] as never },
      }));
      for (const id of ['resp-only', 'gem-only', 'none-x']) {
        config.set('provider', 'anthropic');
        config.set('model', 'before');
        config.set('protocol', 'anthropic');
        expect(setProvider(id), id).toBe(false);
        expect([config.get('provider'), config.get('model'), config.get('protocol')], id).toEqual(['anthropic', 'before', 'anthropic']);
      }
    });

    it('returns false and writes NOTHING for an unknown id, a degenerate one and a name of Object.prototype (3.14.0 wrote the provider and then threw)', () => {
      config.set('provider', 'anthropic');
      config.set('model', 'before');
      config.set('protocol', 'anthropic');
      for (const id of ['no-such-provider', '', ' ', 'Z.AI', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
        expect(setProvider(id), JSON.stringify(id)).toBe(false);
        expect([config.get('provider'), config.get('model'), config.get('protocol')], JSON.stringify(id)).toEqual(['anthropic', 'before', 'anthropic']);
      }
    });

    it('sets every built-in provider to its own default model and protocol', () => {
      for (const [id, model, protocol] of [['z.ai', 'glm-5.3', 'openai'], ['anthropic', 'claude-opus-5-5', 'anthropic'], ['minimax', 'MiniMax-M3.1-Flash', 'anthropic'], ['ollama', 'llama3.2', 'openai']]) {
        expect(setProvider(id)).toBe(true);
        expect([config.get('provider'), config.get('model'), config.get('protocol')]).toEqual([id, model, protocol]);
      }
    });
  });

  describe('getModelsForCurrentProvider', () => {
    it('lists the visible models of the registry as `id -> name - description`, in list order', () => {
      setProviderSource(source({ 'z.ai': { models: { list: [
        { id: 'one', name: 'One', description: 'first' }, { id: 'gone', hidden: true, name: 'G' }, { id: 'old', replacedBy: 'one' }, { id: 'two', name: 'Two', description: 'second' },
      ], endpoint: null } as never } }));
      config.set('provider', 'z.ai');
      expect(Object.entries(getModelsForCurrentProvider())).toEqual([['one', 'One - first'], ['two', 'Two - second']]);
    });

    it('is the built-in picker list for a built-in provider, and empty for Ollama (SCHEMA 21 #12) and for custom', () => {
      config.set('provider', 'z.ai');
      expect(Object.keys(getModelsForCurrentProvider())).toEqual(['glm-5.3', 'glm-5.3-flash']);
      config.set('provider', 'ollama');
      expect(getModelsForCurrentProvider()).toEqual({});
      config.set('provider', 'custom');
      expect(getModelsForCurrentProvider()).toEqual({});
    });

    it('is empty for an unknown provider and for names of Object.prototype members (3.14.0 threw: `provider.models is not iterable`)', () => {
      for (const stored of ['no-such-provider', '', 'constructor', '__proto__', 'toString']) {
        config.set('provider', stored);
        expect(getModelsForCurrentProvider(), JSON.stringify(stored)).toEqual({});
      }
    });
  });

  describe('getConfiguredProviders', () => {
    it('shows the name the registry gives, and the id itself for an unknown provider', () => {
      setProviderSource(source({ 'local-x': { name: 'Local X' }, 'z.ai': { name: 'Renamed' } }));
      config.set('configuredProviderIds', ['z.ai', 'local-x', 'retired-provider']);
      expect(getConfiguredProviders()).toEqual([
        { id: 'z.ai', name: 'Renamed' }, { id: 'local-x', name: 'Local X' }, { id: 'retired-provider', name: 'retired-provider' },
      ]);
    });

    it('shows a name of an Object.prototype member as itself, not as the name of the function ("Object")', () => {
      config.set('configuredProviderIds', ['constructor', 'toString', 'anthropic']);
      expect(getConfiguredProviders()).toEqual([
        { id: 'constructor', name: 'constructor' }, { id: 'toString', name: 'toString' }, { id: 'anthropic', name: 'Anthropic' },
      ]);
    });
  });
});


// ─── setProvider and the wire of an agent turn come from the registry (step 3.3d) ───

describe('setProvider writes the protocol the registry says the provider starts on', () => {
  const cat = legacyCatalogueForGolden();
  const saved: Record<string, unknown> = {};
  beforeEach(() => { for (const k of ['provider', 'model', 'protocol'] as const) saved[k] = config.get(k); });
  afterEach(() => {
    resetProviderSource();
    for (const k of ['provider', 'model', 'protocol'] as const) config.set(k, saved[k] as never);
  });

  it.each(Object.keys(cat.providers))('%s: the same stored protocol as the 3.14.0 catalogue wrote', (id) => {
    config.set('protocol', id === 'anthropic' ? 'openai' : 'anthropic');
    expect(setProvider(id)).toBe(true);
    expect(config.get('protocol')).toBe(cat.providers[id].defaultProtocol);
  });
});

describe('agentOpenAIWire: the endpoint an agent turn goes to, decided by the registry (step 3.3d)', () => {
  const envBefore = { wire: process.env.CODEEP_OPENAI_WIRE_API, base: process.env.OPENAI_BASE_URL };
  const saved: Record<string, unknown> = {};
  beforeEach(() => {
    for (const k of ['provider', 'model', 'protocol', 'openaiWireApi', 'customBaseUrl'] as const) saved[k] = config.get(k);
    delete process.env.CODEEP_OPENAI_WIRE_API;
    delete process.env.OPENAI_BASE_URL;
    config.delete('openaiWireApi');
    config.set('protocol', 'openai');
  });
  afterEach(() => {
    resetProviderSource();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) config.delete(k as 'openaiWireApi');
      else config.set(k as 'provider', v as string);
    }
    for (const [name, value] of [['CODEEP_OPENAI_WIRE_API', envBefore.wire], ['OPENAI_BASE_URL', envBefore.base]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('is Responses for a listed model at the official address under the default switch, chat for everything else', () => {
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('responses');
    expect(agentOpenAIWire('openai', 'gpt-4.1')).toBe('chat');
    expect(agentOpenAIWire('openai', 'gpt-6-sol-2026-09-01')).toBe('chat');
    expect(agentOpenAIWire('z.ai', 'glm-5.3')).toBe('chat');
    expect(agentOpenAIWire('no-such-provider', 'gpt-6-sol')).toBe('chat');
  });

  // Re-pinned in step 3.6a O6: the address that decides is the openai-chat entry of the FILE (the migration wrote OPENAI_BASE_URL there once); the variable itself is not followed.
  it('the openai-chat address of the file decides by exact equality with the Responses entry: a proxy and another path stay on chat; the variable alone changes nothing', () => {
    process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1';
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('responses'); // the variable is not followed: the built-in address
    delete process.env.OPENAI_BASE_URL;
    setProviderSource(migratedOpenai('https://api.openai.com/v1/'));
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('responses');
    for (const base of ['https://proxy.example.test/v1', 'https://api.openai.com/v9']) {
      setProviderSource(migratedOpenai(base));
      expect(agentOpenAIWire('openai', 'gpt-6-sol'), base).toBe('chat');
    }
    // a value the 4.0 loader refuses (an upper-case scheme) is not migrated: openai keeps the official address (a NAMED difference: 3.14.0 stayed on chat at that address)
    setProviderSource(migratedOpenai('HTTPS://API.OPENAI.COM/V1'));
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('responses');
  });

  it('the switch: chat is the kill switch, responses forces it through a proxy and for an unlisted model; the environment beats the config', () => {
    config.set('openaiWireApi', 'chat');
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('chat');
    process.env.CODEEP_OPENAI_WIRE_API = 'auto';
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('responses');
    delete process.env.CODEEP_OPENAI_WIRE_API;
    config.set('openaiWireApi', 'responses');
    expect(agentOpenAIWire('openai', 'gpt-4.1')).toBe('responses');
    expect(agentOpenAIWire('z.ai', 'glm-5.3')).toBe('chat'); // z.ai has no Responses entry
    // Re-pinned in step 3.6a: through a proxy the force no longer reaches Responses. The migration moves ONLY the openai-chat entry (SCHEMA 19.1), so the Responses entry is at
    // another address than the chat entry and is never a candidate (3.5a review C-1). 3.14.0 sent a forced Responses turn to <proxy>/responses: a NAMED difference (report).
    setProviderSource(migratedOpenai('https://proxy.example.test/v1'));
    expect(agentOpenAIWire('openai', 'gpt-4.1')).toBe('chat');
    resetProviderSource();
    config.set('openaiWireApi', 'garbage' as never);
    expect(agentOpenAIWire('openai', 'gpt-4.1')).toBe('chat');
  });

  it('the stored protocol: anything but `openai` is chat, and the default is the configured one', () => {
    expect(agentOpenAIWire('openai', 'gpt-6-sol', 'anthropic')).toBe('chat');
    expect(agentOpenAIWire('openai', 'gpt-6-sol', undefined as never)).toBe('responses'); // the default parameter reads config.protocol = openai
    config.set('protocol', 'anthropic');
    expect(agentOpenAIWire('openai', 'gpt-6-sol')).toBe('chat');
  });

  it('a provider only the registry knows is decided on ITS entries (its own address is the official one for it)', () => {
    const base = BUILT_IN_SOURCE.get('openai') as ProviderConfig;
    const gw = { ...base, id: 'gw-x', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://gw.example.test/v1' }, { protocol: 'openai-responses', baseUrl: 'https://gw.example.test/v1' }] } as unknown as ProviderConfig;
    setProviderSource({ ids: () => ['gw-x'], get: (id) => (id === 'gw-x' ? gw : null) });
    // resolveBaseUrl asks the registry for the address since 3.3e: for gw-x it is the address of its own chat entry, which IS the official one for it, so the
    // Responses upgrade of a model that supports it applies (3.3d, while the address still came from the old catalogue, this said `chat`)
    expect(agentOpenAIWire('gw-x', 'gpt-6-sol')).toBe('responses');
    config.set('openaiWireApi', 'chat');
    expect(agentOpenAIWire('gw-x', 'gpt-6-sol')).toBe('chat');
  });
});

// ─── Step 3.3e: the default address is the registry's, the user's overrides are untouched ───────────────────────────────

// Re-pinned in step 3.6a O6: until then this describe pinned the three overrides of 3.14.0 on top of the entry (ollamaUrl + /v1, customBaseUrl, OPENAI_BASE_URL). They are gone from
// the path of a request: the migration wrote them into the file once (config/providerMigration.ts), and resolveBaseUrl is the entry's address for EVERY id.
describe('resolveBaseUrl: the address of the entry in the providers file, for every id; no setting moves it (step 3.3e E3, step 3.6a O6)', () => {
  const SAVED = ['ollamaUrl', 'customBaseUrl'] as const;
  const saved: Record<string, unknown> = {};
  let savedEnv: string | undefined;
  beforeEach(() => {
    for (const k of SAVED) saved[k] = config.get(k);
    savedEnv = process.env.OPENAI_BASE_URL;
    delete process.env.OPENAI_BASE_URL;
  });
  afterEach(() => {
    resetProviderSource();
    for (const k of SAVED) config.set(k, saved[k] as never);
    if (savedEnv === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = savedEnv;
  });
  const legacy = legacyCatalogueForGolden();

  it('is the address of the entry for all 24 providers on both stored protocols (what getProviderBaseUrl said), the three of 3.x included', () => {
    for (const id of Object.keys(legacy.providers)) {
      for (const protocol of ['openai', 'anthropic'] as const) {
        const expected = legacy.providers[id].protocols[protocol]?.baseUrl || null;
        expect(resolveBaseUrl(id, protocol), `${id} ${protocol}`).toBe(expected);
      }
    }
  });

  it('ollamaUrl, customBaseUrl and OPENAI_BASE_URL are not read: whatever they hold, the address is the entry\'s', () => {
    config.set('ollamaUrl', 'http://h:1/');
    config.set('customBaseUrl', 'http://c:1/v1/');
    process.env.OPENAI_BASE_URL = ' http://p/v1// ';
    expect(resolveBaseUrl('ollama', 'openai')).toBe('http://localhost:11434/v1');
    expect(resolveBaseUrl('custom', 'openai')).toBe('http://localhost:8000/v1');
    expect(resolveBaseUrl('openai', 'openai')).toBe('https://api.openai.com/v1');
    expect(resolveBaseUrl('ollama', 'anthropic')).toBeNull();
    expect(resolveBaseUrl('custom', 'anthropic')).toBeNull();
    expect(resolveBaseUrl('openai', 'anthropic')).toBeNull();
    expect(resolveBaseUrl('anthropic', 'anthropic')).toBe('https://api.anthropic.com');
  });

  it('after a migration of those settings the file holds them, and that is where the address comes from (the 3.x results: ollamaUrl + /v1, trimmed, no trailing slashes)', () => {
    setProviderSource(sourceOfElements(migratedElements({ ollamaUrl: 'http://h:1/', customBaseUrl: 'http://c:1/v1/', openaiBaseUrl: ' http://p/v1// ' }).elements));
    delete process.env.OPENAI_BASE_URL;
    config.set('ollamaUrl', 'http://localhost:11434');
    config.set('customBaseUrl', '');
    expect(resolveBaseUrl('ollama', 'openai')).toBe('http://h:1/v1');
    expect(resolveBaseUrl('custom', 'openai')).toBe('http://c:1/v1');
    expect(resolveBaseUrl('openai', 'openai')).toBe('http://p/v1');
    for (const id of ['z.ai', 'anthropic', 'openrouter']) expect(resolveBaseUrl(id, 'openai'), id).not.toBe('http://p/v1');
    setProviderSource(sourceOfElements(migratedElements({ ollamaUrl: 'http://h:1/v1' }).elements));
    expect(resolveBaseUrl('ollama', 'openai')).toBe('http://h:1/v1/v1');
  });

  it('is null for an unknown provider, for a protocol that is not a stored protocol, and for a name from Object.prototype, which 3.x threw on (SCHEMA 21 #15)', () => {
    for (const id of ['no-such-provider', '', ' ', 'Z.AI', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(resolveBaseUrl(id, 'openai'), id).toBeNull();
      expect(resolveBaseUrl(id, 'anthropic'), id).toBeNull();
    }
    expect(resolveBaseUrl('z.ai', 'garbage' as never)).toBeNull();
    expect(resolveBaseUrl('z.ai', undefined as never)).toBeNull();
    expect(resolveBaseUrl('z.ai', 'constructor' as never)).toBeNull();
  });

  it('takes the default from the REGISTRY: a provider only the registry knows has its own address; a protocol it does not offer has none', () => {
    const base = BUILT_IN_SOURCE.get('anthropic') as ProviderConfig;
    const only = { ...base, id: 'gw-y', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://gw-y.example.test/v1' }] } as unknown as ProviderConfig;
    setProviderSource({ ids: () => ['gw-y'], get: (id) => (id === 'gw-y' ? only : null) });
    expect(resolveBaseUrl('gw-y', 'openai')).toBe('https://gw-y.example.test/v1');
    expect(resolveBaseUrl('gw-y', 'anthropic')).toBeNull();
    expect(resolveBaseUrl('z.ai', 'openai')).toBeNull(); // not in this source
  });
});

describe('setProvider answers true for every provider the CLI lists (step 3.3e, E12)', () => {
  // The three callers that used to ignore the answer (the first-run screen, /logout, the provider chosen after an account sync) cannot be wrong
  // about a built-in provider. If this ever fails, a provider is LISTED that setProvider refuses, and step 3.5 (provider files) must decide how
  // the picker shows it before it adds one.
  const saved = { provider: config.get('provider'), model: config.get('model'), protocol: config.get('protocol') };
  afterEach(() => { for (const [k, v] of Object.entries(saved)) config.set(k as never, v as never); });

  it('every id of listProviders() is selectable and offers a stored protocol', () => {
    const listed = listProviders();
    expect(listed.length).toBe(24);
    for (const { id } of listed) {
      expect(offeredStoredProtocols(id).length, id).toBeGreaterThan(0);
      expect(setProvider(id), id).toBe(true);
    }
  });
});

// Codeep 4.0 (O16, O17): the 3.x account and telemetry keys are deleted on every launch (Codeep 3 on the same machine shares the file and can write them back).
describe('the retired codeep.dev keys', () => {
  const originalDir = process.env.CODEEP_CONFIG_DIR;
  const dirs: string[] = [];

  afterEach(() => {
    process.env.CODEEP_CONFIG_DIR = originalDir;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    vi.resetModules();
  });

  /** config/index.ts loaded fresh over a config.json holding `stored`; returns the file as it is after the load. */
  async function loadOver(stored: Record<string, unknown>): Promise<Record<string, unknown>> {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-retired-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify(stored));
    process.env.CODEEP_CONFIG_DIR = dir;
    vi.resetModules();
    await import('./index');
    return JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as Record<string, unknown>;
  }

  const RETIRED = {
    syncToken: 'made-up-sync-token-0001', githubId: '4242', githubUsername: 'someone', deviceId: 'dev-1', telemetry: true, syncKeysToCloud: true,
  };

  it('are gone from the file after a launch, from a migrated config and from one written by Codeep 3 after it', async () => {
    for (const migrationVersion of [undefined, 4, 99]) {
      const after = await loadOver({ ...RETIRED, ...(migrationVersion === undefined ? {} : { migrationVersion }), agentMode: 'off' });
      for (const key of Object.keys(RETIRED)) expect(after, `${key} (migrationVersion ${migrationVersion})`).not.toHaveProperty(key);
      expect(after.agentMode).toBe('off');
    }
  });

  it('the list names exactly the six 3.x keys', async () => {
    await loadOver({});
    const { RETIRED_CLOUD_KEYS } = await import('./index');
    expect([...RETIRED_CLOUD_KEYS].sort()).toEqual(Object.keys(RETIRED).sort());
  });
});
