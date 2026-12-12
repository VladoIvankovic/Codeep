import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearApiKey, config, isEnvApproved, setApiKey, storedKeyOrigins } from '../../config/index';
import { AsyncEntry } from '@napi-rs/keyring';
import { loginCommand } from './loginMenu';
import { queueProviderChange } from './providerCommandState';
import { providerCommand } from './providerMenu';
import * as cli from '../../utils/providerCommand';
import { legacyTemplateElement as templateElement } from '../../providers/__fixtures__/legacySource';
import { defaultProvidersPath } from '../../config/providerFile';
import { reloadProviders } from '../../config/providerReload';
import { providerInfo, resetProviderSource } from '../../config/providerRegistry';
import type { ConfirmOptions } from '../App';
import type { AppCommandContext } from '../commands';
import { handleProviderWizard } from './providerWizard';

const file = defaultProvidersPath(); // worker's isolated CODEEP_CONFIG_DIR and fake keychain
const original = 'https://old.example';
const destination = 'https://new.example';
const secret = 'not-a-real-key-WIZARD-12345';
const provider = (id: string) => ({ id, name: id, protocols: [{ protocol: 'openai-chat', baseUrl: original }] });
const doc = (...providers: unknown[]) => JSON.stringify({ schemaVersion: 1, providers });
const bytes = () => readFileSync(file, 'utf8');
const refreshCurrent = () => reloadProviders(file, { onlyIfChanged: true, envNotice: false });
const ids = (): string[] => JSON.parse(bytes()).providers.map((p: { id: string }) => p.id);
const add = ['add', 'added', '--name', 'Added', '--url', destination, '--env-key', 'NEW_KEY'];
const source = join(dirname(file), 'import with spaces.json');

type Item = { key: string; label: string; description?: string };
function host(decide: (q: ConfirmOptions) => void = q => q.onCancel?.()) {
  const pages: string[] = [];
  const app = {
    notify: vi.fn(), notifyWarn: vi.fn(), addMessage: vi.fn(),
    showLogin: vi.fn<(_items: {keyOrigin?: string | null}[], _answer: (result: {providerId: string; apiKey: string}) => Promise<void>) => void>(),
    showSelect: vi.fn<(_title: string, _items: Item[], _current: string, _pick: (i: Item) => Promise<void>) => void>(),
    // a question with a typed answer (/provider add): Enter on what it offers
    showText: vi.fn((_prompt: string, initial: string, answer: (value: string | null) => void) => { answer(initial); }),
    showConfirm: vi.fn((q: ConfirmOptions) => {
      expect(q.quickAnswer).not.toBe(true);
      pages.push(...q.message);
      if (q.confirmLabel === 'Next' || q.confirmLabel === 'Done') q.onConfirm();
      else decide(q);
    }),
  };
  const refresh = vi.fn(refreshCurrent);
  const running = vi.fn(() => false);
  const ctx = { app, refreshProviderFile: refresh, isAgentRunning: running } as unknown as AppCommandContext;
  return { app, ctx, refresh, running, run: (args: string[]) => handleProviderWizard(args, ctx), output: () => pages.join(' ') };
}

beforeEach(() => {
  resetProviderSource();
  config.set('provider', 'alpha');
  config.set('approvedEnvKeys', []);
  writeFileSync(file, doc(provider('alpha')));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('unexpected fetch'); }));
});
afterEach(async () => {
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await clearApiKey('alpha');
  resetProviderSource();
  for (const p of [file, `${file}.bak`, source]) rmSync(p, { force: true });
});

describe('TUI transport with the real provider commands, disk writer and origin-bound key store', () => {
  it('does not consume list/use, accept bypass flags, read stdin, fetch URLs, or ask for secrets', async () => {
    const h = host(q => q.onConfirm());
    const before = bytes();
    for (const args of [[], ['list'], ['use', 'alpha'], ['toString']]) expect(await h.run(args)).toBe(false);
    for (const args of [['import', '-'], ['import', 'https://catalog.example/file'], [...add, '--yes'], ['edit', 'alpha', destination, '--move-key'], ['add', '--key', secret]]) {
      expect(await h.run(args)).toBe(true);
    }
    expect(h.app.showConfirm.mock.calls.every(([q]) => q.confirmLabel !== 'Yes')).toBe(true);
    expect(h.output()).not.toContain(secret);
    expect(bytes()).toBe(before);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.app.addMessage).not.toHaveBeenCalled();
  });

  it('adds to an existing file and approves only the typed triple; no CLI reload hint or env value in the UI', async () => {
    vi.stubEnv('NEW_KEY', secret);
    const h = host(q => q.onConfirm());
    await h.run(add);
    expect(ids()).toEqual(['alpha', 'added']);
    expect(isEnvApproved('added', destination, 'NEW_KEY')).toBe(true);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.output()).toContain('will approve');
    expect(h.output()).toContain('Codeep is using the current providers.json');
    expect(h.output()).not.toMatch(/does not watch|not-a-real-key/);
  });

  it.each(['invalid JSON', 'the file no longer exists'])('reports a committed write separately from an unreadable refresh: %s', async reason => {
    await refreshCurrent();
    const h = host(q => q.onConfirm());
    let committed: string[] = [];
    h.refresh.mockImplementationOnce(() => {
      committed = ids(); // What the wizard wrote, before another process replaced or removed it.
      if (reason === 'invalid JSON') writeFileSync(file, `{${secret}`);
      else rmSync(file);
      return refreshCurrent();
    });
    await h.run(add);
    expect(committed).toEqual(['alpha', 'added']);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(await h.refresh.mock.results[0].value).toMatchObject({ status: 'applied', state: { kind: 'unreadable' } });
    expect(h.output()).toContain('File saved, but Codeep could not read the current providers.json. Reopen /provider when idle');
    expect(h.output()).not.toMatch(/Codeep is using|not-a-real-key/);
    expect(h.app.addMessage).not.toHaveBeenCalled();
    if (reason === 'invalid JSON') expect(bytes()).toBe(`{${secret}`);
    else expect(existsSync(file)).toBe(false);

    await providerCommand(['list'], h.ctx);
    expect(h.app.showSelect).not.toHaveBeenCalled();
    expect(h.app.addMessage).toHaveBeenCalledTimes(1);
    expect(h.app.addMessage).toHaveBeenCalledWith({ role: 'system', content: expect.stringContaining(reason) });
  });

  it.each(['no hook', 'no result', 'exception', 'deferred', 'foreign-source'] as const)('does not confirm a reload after a write with %s', async outcome => {
    const h = host(q => q.onConfirm());
    if (outcome === 'no hook') delete h.ctx.refreshProviderFile;
    else if (outcome === 'no result') h.ctx.refreshProviderFile = async () => {};
    else if (outcome === 'exception') h.refresh.mockRejectedValueOnce(new Error(secret));
    else h.refresh.mockResolvedValueOnce({ ...await refreshCurrent(), status: outcome });
    await h.run(add);
    expect(ids()).toEqual(['alpha', 'added']);
    expect(h.output()).toContain('File saved. Reload not confirmed; reopen /provider when idle.');
    expect(h.output()).not.toContain(secret);
  });

  it('a missing-file import creates the file with what was accepted (Codeep 4 starts with none); no migration record, no proxy approval', async () => {
    rmSync(file);
    vi.stubEnv('OPENAI_BASE_URL', destination);
    vi.stubEnv('OPENAI_API_KEY', secret);
    writeFileSync(source, doc(provider('one')));
    const h = host(q => q.onConfirm());
    await h.run(['import', source]);
    expect(h.output()).not.toContain(secret);
    expect(ids()).toEqual(['one']);
    // the create may record that the migration ran (nothing of Codeep 3 to carry here); it never records the shell's OPENAI_BASE_URL
    expect((config.get('migratedAddresses') as { openai?: unknown } | undefined)?.openai).toBeUndefined();
    expect(isEnvApproved('openai', destination, 'OPENAI_API_KEY')).toBe(false);
  });

  it('a changed destination is not overwritten or approved', async () => {
    const theirs = doc(provider('theirs'));
    const h = host(q => { writeFileSync(file, theirs); q.onConfirm(); });
    await h.run(add);
    expect(bytes()).toBe(theirs);
    expect(isEnvApproved('added', destination, 'NEW_KEY')).toBe(false);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.output()).toMatch(/changed|appeared|exists now/i);
  });

  it('a file that disappeared mid-session is created again with the new provider alone (there is no provider list to reseed it with)', async () => {
    await reloadProviders(file, { reconcile: false });
    rmSync(file);
    const h = host(q => q.onConfirm());
    await h.run(add);
    expect(ids()).toEqual(['added']);
  });

  it('rejects invalid addresses and read-only or broken targets without a question', async () => {
    const h = host(() => { throw new Error('unexpected write question'); });
    await h.run(['edit', 'alpha', `https://user:${secret}@bad.example`]);
    expect(h.output()).toContain('password');
    expect(h.output()).not.toContain(secret);
    for (const before of ['{', JSON.stringify({ schemaVersion: 42, providers: [] })]) {
      writeFileSync(file, before);
      await h.run(add);
      expect(bytes()).toBe(before);
    }
    expect(h.app.showConfirm.mock.calls.every(([q]) => q.confirmLabel !== 'Yes')).toBe(true);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('imports only individually accepted entries; Cancel on the second candidate discards the first Yes', async () => {
    writeFileSync(source, doc(provider('alpha'), { ...provider('bad'), token: secret }, provider('one'), provider('two')));
    const h = host(q => q.message.join(' ').includes('Import two?') ? q.onCancel?.() : q.onConfirm());
    await h.run(['import', ...source.split(' ')]);
    expect(ids()).toEqual(['alpha']);
    expect(h.output()).toContain('rejected');
    expect(h.output()).not.toContain(secret);
    expect(h.refresh).not.toHaveBeenCalled();
    const choose = host(q => q.message.join(' ').includes('Import one?') ? q.extraOption!.onSelect() : q.onConfirm());
    await choose.run(['import', source]);
    expect(ids()).toEqual(['alpha', 'two']);
    expect(choose.refresh).toHaveBeenCalledTimes(1);
  });

  it.each(['cancel', 'keep', 'move', 'conflict'])('requires a distinct key decision: %s', async action => {
    await reloadProviders(file, { reconcile: false });
    await setApiKey(secret, 'alpha', original);
    const h = host(q => {
      if (!q.extraOption) { q.onConfirm(); return; }
      expect(q.message.join(' ')).toContain(`from ${original} to ${destination}`);
      expect(q.extraOption.label).toBe('Keep key');
      if (action === 'cancel') q.onCancel!();
      else if (action === 'keep') q.extraOption.onSelect();
      else { if (action === 'conflict') writeFileSync(file, doc(provider('concurrent'))); q.onConfirm(); }
    });
    await h.run(['edit', 'alpha', destination]);
    expect(h.app.showConfirm.mock.calls.filter(([q]) => q.extraOption)).toHaveLength(1);
    expect(storedKeyOrigins('alpha')).toEqual([action === 'move' ? destination : original]);
    expect(bytes().includes(destination)).toBe(action === 'move' || action === 'keep');
    expect(h.refresh).toHaveBeenCalledTimes(action === 'move' || action === 'keep' ? 1 : 0);
    expect(h.output()).not.toContain(secret);
    expect(h.app.addMessage).not.toHaveBeenCalled();
  });

  it('preview and Cancel leave a pending legacy record untouched and offer no uncertain key move', async () => {
    writeFileSync(file, doc(templateElement('kimi')));
    await reloadProviders(file, { reconcile: false });
    config.set('configuredProviderIds', ['kimi']);
    config.set('apiKeys', { kimi: secret });
    const before = JSON.stringify(config.store);
    try {
      const h = host();
      await h.run(['set-url', 'kimi', destination]);
      expect(h.output()).toContain('Change the address of kimi?');
      expect(h.output()).not.toMatch(/NOT moved unless|not-a-real-key/);
      expect(JSON.stringify(config.store)).toBe(before);
      expect(storedKeyOrigins('kimi')).toEqual([]);
      expect(h.refresh).not.toHaveBeenCalled();
    } finally { await clearApiKey('kimi'); }
  });

  it('uses the host reload for active removal, not the CLI reconciler', async () => {
    writeFileSync(file, doc(provider('alpha'), provider('beta')));
    await reloadProviders(file, { reconcile: false });
    const h = host(q => q.onConfirm());
    h.refresh.mockImplementation(async () => {
      expect(config.get('provider')).toBe('alpha');
      expect(providerInfo('alpha')).not.toBeNull();
      return refreshCurrent();
    });
    await h.run(['remove', 'alpha']);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(config.get('provider')).toBe('beta');
  });

  it('a failed key move is a partial success: refresh the committed file after the move attempt', async () => {
    await reloadProviders(file, { reconcile: false });
    await setApiKey(secret, 'alpha', original);
    const h = host(q => q.onConfirm());
    // Another writer occupies the destination between preview and the move. Never overwrite that key.
    let askMove!: ConfirmOptions;
    h.app.showConfirm.mockImplementation(q => { if (q.extraOption) askMove = q; else q.onConfirm(); });
    const done = h.run(['set-url', 'alpha', destination]);
    await vi.waitFor(() => expect(askMove).toBeDefined());
    await setApiKey('separate-key-at-destination', 'alpha', destination);
    askMove.onConfirm();
    await done;
    expect(bytes()).toContain(destination);
    expect(storedKeyOrigins('alpha').sort()).toEqual([destination, original].sort());
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it('a later /login waits even after the key move checked the destination; its newer key survives', async () => {
    await reloadProviders(file, { reconcile: false });
    await setApiKey(secret, 'alpha', original);
    const h = host(q => q.onConfirm());

    const store = AsyncEntry.prototype.setPassword;
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const delayed = vi.spyOn(AsyncEntry.prototype, 'setPassword').mockImplementationOnce(async function (this: AsyncEntry, value: string) {
      await gate; // actual backend copy, AFTER moveReadKey's empty-slot check
      return store.call(this, value);
    });
    const move = h.run(['set-url', 'alpha', destination]);
    let opening: Promise<void>;
    try {
      await vi.waitFor(() => expect(delayed).toHaveBeenCalledWith(secret));
      expect(bytes()).toContain(destination);
      opening = loginCommand(h.ctx);
      await new Promise<void>(r => setImmediate(r));
      expect(h.app.showLogin).not.toHaveBeenCalled();
      expect(h.refresh).not.toHaveBeenCalled();
    } finally { release(); }
    await move;
    await opening;
    const [items, answer] = h.app.showLogin.mock.calls[0];
    expect(items[0].keyOrigin).toBe(destination);
    const newer = 'fake-newer-login-key-456';
    await answer({ providerId: 'alpha', apiKey: newer });
    expect(await new AsyncEntry('codeep', `api-key-alpha@${destination}`).getPassword()).toBe(newer);
    expect(storedKeyOrigins('alpha')).toEqual([destination]);
  });

  it('rechecks selection inside the commit queue, after consent', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const earlier = queueProviderChange(async () => { await gate; config.set('model', 'changed-after-review'); });
    let answered = false;
    const h = host(q => { answered = true; q.onConfirm(); });
    const pending = h.run(add);
    try {
      await new Promise<void>(r => setImmediate(r));
      expect(answered).toBe(true); // no queue while waiting for a person
      expect(ids()).toEqual(['alpha']);
    } finally { release(); }
    await Promise.all([earlier, pending]);
    expect(ids()).toEqual(['alpha']);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('/provider add asks three questions, including in an explicitly empty file: the kind of server, its address, a model; then it writes', async () => {
    writeFileSync(file, doc());
    const h = host(q => q.onConfirm());
    const running = h.run(['add']);
    await vi.waitFor(() => expect(h.app.showSelect).toHaveBeenCalled());
    const [title, items, , pick] = h.app.showSelect.mock.calls[0];
    expect(title).toBe('Add a provider');
    await pick(items.find(i => i.key === 'ollama')!);
    await running;
    await vi.waitFor(() => expect(existsSync(file) && ids()).toEqual(['ollama']));
    expect(JSON.parse(bytes()).providers[0]).toMatchObject({ id: 'ollama', kind: 'ollama', protocols: [{ protocol: 'openai-chat', baseUrl: 'http://localhost:11434/v1' }] });
    expect(h.app.showText).toHaveBeenCalledTimes(2);
  });

  it('binds the picker revision to the command read even when a replacement preserves both id and position', async () => {
    const h = host(q => q.onConfirm());
    await h.run(['remove']);
    const [, items, , pick] = h.app.showSelect.mock.calls[0];
    const replacement = doc({ ...provider('alpha'), name: 'Different file' });
    const real = cli.runProviderCommand;
    vi.spyOn(cli, 'runProviderCommand').mockImplementationOnce((args, io) => {
      writeFileSync(file, replacement); // handoff, after renderer callback checks, before CLI read
      return real(args, io);
    });
    await pick(items[0]);
    expect(h.output()).toContain('Reopen the wizard');
    expect(h.app.showConfirm.mock.calls.some(([q]) => q.confirmLabel === 'Yes')).toBe(false);
    expect(bytes()).toBe(replacement);
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('a stale picker position, superseded callback or changed selection cannot mutate another entry', async () => {
    const h = host(q => q.onConfirm());
    await h.run(['remove']);
    const [, items, , first] = h.app.showSelect.mock.calls[0];
    writeFileSync(file, doc(provider('beta')));
    await first(items[0]);
    await h.run(['remove']);
    const [, items2, , second] = h.app.showSelect.mock.calls[1];
    await h.run(['import']);
    await second(items2[0]);
    await h.run(['remove']);
    const [, items3, , third] = h.app.showSelect.mock.calls[2];
    config.set('provider', 'beta');
    await third(items3[0]);
    expect(ids()).toEqual(['beta']);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('does not let a superseded confirmation write and never holds the provider queue across user input', async () => {
    let old!: ConfirmOptions;
    const h = host(q => { old = q; });
    const obsolete = h.run(['remove', 'alpha']);
    expect(old).toBeDefined();
    await h.run(['import']);
    old.onConfirm();
    await obsolete;
    expect(ids()).toEqual(['alpha']);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('refuses an active run, including one that starts during review', async () => {
    const h = host(q => { h.running.mockReturnValue(true); q.onConfirm(); });
    await h.run(['remove', 'alpha']);
    await h.run(add);
    expect(ids()).toEqual(['alpha']);
    expect(h.app.notifyWarn).toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });
});
