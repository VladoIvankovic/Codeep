/**
 * Moving a stored key over the REAL key store (step 3.5b2 review C-1): `codeep provider set-url ... --move-key` when the DESTINATION slot already holds a key that is not in the
 * index (an orphan: a lost or replaced configuration, the keychain is global) and ONE keychain read of that destination fails. The real KeychainStorage swallows a failed read into
 * "no key", which made the destination look free and the other key was overwritten; the strict probe (`hasApiKeyStrict`) says "cannot tell" and nothing is touched.
 * Real stack: runProviderCommand -> moveApiKeySlot -> keyStore.moveSlot -> utils/keychain.ts SmartStorage/KeychainStorage -> @napi-rs/keyring (an in-memory fake with fault
 * injection here). Invented keys only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'fs';

const kc = vi.hoisted(() => ({
  store: new Map<string, string>(),
  failReads: new Map<string, number>(), // account -> how many of its next getPassword calls reject
  failDeletes: new Set<string>(), // accounts whose deletePassword rejects (KeychainStorage swallows it)
  failReadAfterDelete: new Set<string>(), // accounts whose getPassword rejects once a delete of them was attempted
  deleteAttempted: new Set<string>(),
  /** What a read of a MISSING item gives: null (the old fakes), undefined (what @napi-rs/keyring declares: Option<String>), or a NoEntry error (its doc comment). */
  missing: 'null' as 'null' | 'undefined' | 'noentry',
  log: [] as string[],
}));
vi.mock('@napi-rs/keyring', () => {
  const k = (service: string, account: string) => `${service}::${account}`;
  class AsyncEntry {
    constructor(private service: string, private account: string) {}
    async getPassword() {
      kc.log.push(`get ${this.account}`);
      if (kc.failReadAfterDelete.has(this.account) && kc.deleteAttempted.has(this.account)) throw new Error('injected: the check after the delete failed');
      const left = kc.failReads.get(this.account) ?? 0;
      if (left > 0) { kc.failReads.set(this.account, left - 1); throw new Error('injected: User interaction is not allowed / access denied'); }
      const found = kc.store.get(k(this.service, this.account));
      if (found !== undefined) return found;
      if (kc.missing === 'undefined') return undefined;
      if (kc.missing === 'noentry') throw Object.assign(new Error('No matching entry found in secure storage'), { code: 'NoEntry' });
      return null;
    }
    async setPassword(value: string) { kc.log.push(`set ${this.account}`); kc.store.set(k(this.service, this.account), value); }
    async deletePassword() {
      kc.log.push(`del ${this.account}`);
      kc.deleteAttempted.add(this.account);
      if (kc.failDeletes.has(this.account)) throw new Error('injected: the delete was refused');
      return kc.store.delete(k(this.service, this.account));
    }
  }
  return { AsyncEntry };
});
const store = vi.hoisted(() => ({ kind: 'standard' as 'standard' | 'ephemeral' | 'override' }));
vi.mock('../config/configStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/configStore')>()),
  configStoreKind: vi.fn(() => store.kind),
}));

import { clearApiKey, config, moveApiKeySlot, setApiKey, storedKeyOrigins } from '../config/index';
import { defaultProvidersPath } from '../config/providerFile';
import { reloadProviders } from '../config/providerReload';
import { resetProviderSource } from '../config/providerRegistry';
import { runProviderCommand } from './providerCommand';
import type { ProviderIO } from './providerCommand';

const MOVED = 'sk-test-0001-moved-key';
const OTHER = 'sk-test-0002-other-key';
const OLD = 'https://old.example';
const NEW = 'https://new.example';
const ACC_OLD = `api-key-acme@${OLD}`;
const ACC_NEW = `api-key-acme@${NEW}`;
const file = (): string => defaultProvidersPath();

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: ProviderIO = {
    log: (l) => out.push(l), error: (l) => err.push(l), env: {}, isTTY: false,
    ask: async () => null,
    readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }),
  };
  const code = await runProviderCommand(args, io);
  return { code, out, err, all: [...out, ...err].join('\n') };
}
async function withAcme(): Promise<void> {
  const body = `${JSON.stringify({ schemaVersion: 1, providers: [{ id: 'acme', name: 'ACME', defaultModel: 'acme-model', protocols: [{ protocol: 'openai-chat', baseUrl: `${OLD}/v1` }] }] }, null, 2)}\n`;
  writeFileSync(file(), body);
  await reloadProviders(file(), { reconcile: false });
}
const SAVED = ['provider', 'model', 'protocol', 'approvedEnvKeys', 'configuredProviders', 'configuredProviderIds', 'apiKeys'] as const;
const saved: Record<string, unknown> = {};
beforeEach(async () => {
  store.kind = 'standard';
  for (const key of SAVED) saved[key] = config.get(key as never);
  config.set('approvedEnvKeys', []);
  config.set('provider', 'z.ai');
  rmSync(file(), { force: true });
  rmSync(`${file()}.bak`, { force: true });
  resetProviderSource();
  kc.store.clear(); kc.failReads.clear(); kc.failDeletes.clear(); kc.failReadAfterDelete.clear(); kc.deleteAttempted.clear(); kc.missing = 'null'; kc.log.length = 0;
  await withAcme();
  await setApiKey(MOVED, 'acme', OLD); // indexed source
  kc.store.set(`codeep::${ACC_NEW}`, OTHER); // an orphan at the destination: in the keychain, not in this configuration's index
  kc.log.length = 0;
});
afterEach(async () => {
  kc.failReads.clear();
  kc.failDeletes.clear();
  kc.failReadAfterDelete.clear();
  kc.deleteAttempted.clear();
  await clearApiKey('acme');
  for (const key of SAVED) config.set(key as never, saved[key] as never);
  rmSync(file(), { force: true });
  rmSync(`${file()}.bak`, { force: true });
  resetProviderSource();
});

describe('C-1: a destination the keychain cannot read is not free', () => {
  it('control (no fault): destination-taken, exit 1, the other key kept', async () => {
    const r = await run(['set-url', 'acme', `${NEW}/v1`, '--yes', '--move-key']);
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toContain(`A key is already stored for acme at ${NEW}`);
    expect(kc.store.get(`codeep::${ACC_NEW}`)).toBe(OTHER);
    expect(kc.store.get(`codeep::${ACC_OLD}`)).toBe(MOVED);
  });

  it('ONE failed getPassword of the destination: not-written, exit 1, BOTH keys where they were, nothing written for the destination', async () => {
    kc.failReads.set(ACC_NEW, 1);
    const r = await run(['set-url', 'acme', `${NEW}/v1`, '--yes', '--move-key']);
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toContain(`The stored key of acme could not be moved: it is still stored for ${OLD}. Store a key for ${NEW} with /login.`);
    expect(kc.store.get(`codeep::${ACC_NEW}`)).toBe(OTHER);
    expect(kc.store.get(`codeep::${ACC_OLD}`)).toBe(MOVED);
    expect(kc.log.filter((l) => l.startsWith('set ') || l.startsWith('del '))).toEqual([]);
    expect(storedKeyOrigins('acme')).toEqual([OLD]);
    expect(r.all).not.toContain(MOVED);
    expect(r.all).not.toContain(OTHER);
  });

  it('library level: one failed destination read -> not-written, the other key kept', async () => {
    kc.failReads.set(ACC_NEW, 1);
    const res = await moveApiKeySlot('acme', OLD, NEW);
    expect(res.status).toBe('not-written');
    expect(kc.store.get(`codeep::${ACC_NEW}`)).toBe(OTHER);
    expect(kc.store.get(`codeep::${ACC_OLD}`)).toBe(MOVED);
  });

  it('a normal move (empty destination, no fault) still moves', async () => {
    kc.store.delete(`codeep::${ACC_NEW}`);
    const r = await run(['set-url', 'acme', `${NEW}/v1`, '--yes', '--move-key']);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Moved the stored key of acme from ${OLD} to ${NEW}.`);
    expect(kc.store.get(`codeep::${ACC_NEW}`)).toBe(MOVED);
    expect(kc.store.has(`codeep::${ACC_OLD}`)).toBe(false);
    expect(storedKeyOrigins('acme')).toEqual([NEW]);
  });

  it('the source: a delete that did not take plus a check that FAILS is not "gone": source-kept, the old record stays indexed (no orphan left behind)', async () => {
    kc.store.delete(`codeep::${ACC_NEW}`);
    kc.failDeletes.add(ACC_OLD);
    kc.failReadAfterDelete.add(ACC_OLD);
    const res = await moveApiKeySlot('acme', OLD, NEW);
    expect(res.status).toBe('source-kept');
    expect(kc.store.get(`codeep::${ACC_OLD}`)).toBe(MOVED);
    expect(kc.store.get(`codeep::${ACC_NEW}`)).toBe(MOVED);
    // the record that is still in the keychain stays in the index, so /logout finds it
    expect(storedKeyOrigins('acme')).toEqual(expect.arrayContaining([OLD, NEW]));
  });

  it('the REAL binding answers a missing item with undefined (Option<String>) or a NoEntry error: either is "free", and a normal move moves', async () => {
    for (const mode of ['undefined', 'noentry'] as const) {
      kc.store.delete(`codeep::${ACC_NEW}`);
      kc.missing = mode;
      const r = await run(['set-url', 'acme', `${NEW}/v1`, '--yes', '--move-key']);
      expect(r.code, mode).toBe(0);
      expect(r.out, mode).toContain(`Moved the stored key of acme from ${OLD} to ${NEW}.`);
      expect(kc.store.get(`codeep::${ACC_NEW}`), mode).toBe(MOVED);
      expect(kc.store.has(`codeep::${ACC_OLD}`), mode).toBe(false);
      // put it back for the second mode
      await clearApiKey('acme');
      await withAcme();
      await setApiKey(MOVED, 'acme', OLD);
    }
  });

  it('the strict probe itself: rethrows a failed read, true/false otherwise; the lenient one still swallows', async () => {
    const { createSecureStorage } = await import('./keychain');
    const s = createSecureStorage(config);
    kc.failReads.set(ACC_NEW, 1);
    await expect(s.hasApiKeyStrict!(`acme@${NEW}`)).rejects.toThrow(/injected/);
    expect(await s.hasApiKeyStrict!(`acme@${NEW}`)).toBe(true);
    kc.failReads.set(ACC_NEW, 1);
    expect(await s.hasApiKey(`acme@${NEW}`)).toBe(false); // unchanged lenient behaviour
    expect(await s.hasApiKeyStrict!('acme@https://none.example')).toBe(false);
  });
});
