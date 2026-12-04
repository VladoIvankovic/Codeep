import { mkdtempSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const origin = 'https://active.example.test';
const activeId = 'z.ai'; // a provider with an adoptable 3.x record, even when the file changes its address
const activeSlot = `${activeId}@${origin}`;

beforeEach(() => {
  vi.resetModules(); // a fresh keysLoaded flag, cache and read set
  vi.stubEnv('CODEEP_CONFIG_DIR', mkdtempSync(join(process.env.CODEEP_CONFIG_DIR!, 'k6-')));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function setup() {
  const cfg = await import('./index');
  const { reloadProviders } = await import('./providerReload');
  const keychain = await import('../utils/keychain');
  const storage = keychain.createSecureStorage(cfg.config); // real storage over the suite's in-memory keyring
  vi.spyOn(keychain, 'createSecureStorage').mockReturnValue(storage);
  const read = vi.spyOn(storage, 'getApiKey');
  const file = join(process.env.CODEEP_CONFIG_DIR!, 'providers.json');
  cfg.config.set('provider', activeId);
  cfg.config.set('protocol', 'openai');
  async function reload(name = 'Active') {
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers: [
      { id: activeId, name, protocols: [{ protocol: 'openai-chat', baseUrl: `${origin}/v1` }], defaultModel: 'test-model' },
    ] }));
    expect((await reloadProviders(file)).status).toBe('applied');
  }
  return { cfg, storage, read, reload };
}

describe('K6: key cache after a providers.json swap', () => {
  it('reads unread indexed slots and the active slot once, then re-reads only the active slot', async () => {
    const { cfg, storage, read, reload } = await setup();
    const otherOrigin = 'https://previous.example.test';
    const previous = `${activeId}@${otherOrigin}`;
    const other = 'beta@https://beta.example.test';
    await storage.setApiKey(previous, 'cached-before-swap');
    cfg.config.set('configuredProviders', [previous]);
    await cfg.loadAllApiKeys();

    await storage.setApiKey(previous, 'external-change');
    await storage.setApiKey(other, 'newly-indexed');
    await storage.setApiKey(activeSlot, 'current-active');
    cfg.config.set('configuredProviders', [previous, other, activeSlot, activeSlot]);
    read.mockClear();
    await reload();
    expect(read.mock.calls.flat().sort()).toEqual([activeSlot, other].sort());
    expect(cfg.getApiKey(activeId, otherOrigin)).toBe('cached-before-swap');
    expect(cfg.getApiKey(activeId, origin)).toBe('current-active');
    expect(cfg.getApiKey('beta', 'https://beta.example.test')).toBe('newly-indexed');
    expect(cfg.unreadKeySlots()).toEqual([]);

    await storage.setApiKey(activeSlot, 'updated-active');
    read.mockClear();
    await reload('Renamed active provider');
    expect(read.mock.calls).toEqual([[activeSlot]]);
    expect(cfg.getApiKey(activeId, origin)).toBe('updated-active');
  });

  it('finds an unindexed active key without adopting an unrelated 3.x record or sweeping bound plaintext', async () => {
    const { cfg, storage, read, reload } = await setup();
    await cfg.loadAllApiKeys();
    await storage.setApiKey(activeSlot, 'written-by-another-client');
    const legacy = [{ providerId: 'kimi', apiKey: 'unrelated-legacy' }, { providerId: activeId, apiKey: 'active-legacy' }];
    const indexed = 'delta@https://delta.example.test';
    const plaintext = { [indexed]: 'plaintext-only' };
    cfg.config.set('configuredProviders', [indexed]);
    cfg.config.set('providerApiKeys', legacy);
    cfg.config.set('apiKeys', plaintext);
    const write = vi.spyOn(storage, 'setApiKey');
    const remove = vi.spyOn(storage, 'deleteApiKey');
    read.mockClear();

    await reload();
    expect(read.mock.calls.flat().sort()).toEqual([activeSlot, indexed].sort());
    expect(cfg.getApiKey(activeId, origin)).toBe('written-by-another-client');
    expect(cfg.getApiKey('delta', 'https://delta.example.test')).toBe('plaintext-only');
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(cfg.config.get('configuredProviders')).toEqual([indexed]);
    expect(cfg.config.get('providerApiKeys')).toEqual(legacy);
    expect(cfg.config.get('apiKeys')).toEqual(plaintext);
    expect(cfg.listApprovedEnvKeys()).toEqual([]);
  });

  it('does not let a held reload read overwrite a same-slot login', async () => {
    const { cfg, storage, read, reload } = await setup();
    await cfg.loadAllApiKeys();
    await storage.setApiKey(activeSlot, 'before-login');
    let finish!: (value: string) => void;
    const held = new Promise<string>((resolve) => { finish = resolve; });
    read.mockReturnValueOnce(held);
    const reloading = reload();
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith(activeSlot));
      await cfg.setApiKey('from-login', activeId, origin);
    } finally {
      finish('before-login');
      await reloading;
    }
    expect(cfg.getApiKey(activeId, origin)).toBe('from-login');
  });
});
