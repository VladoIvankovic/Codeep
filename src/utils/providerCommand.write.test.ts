/**
 * `codeep provider add`, `remove` and `set-url` (step 3.5b2 V5, O2, O3, O6, O8, O9, O10, O12): the preview, the question, `--yes`, the write with `expect`, and what comes after a write
 * (approvals the user typed, the key move the user agreed to, the switch of the active provider). The keychain is the in-memory fake of vitest.setup.ts; keys and variable values
 * are invented. Each test works on the providers.json of this worker's own configuration folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';

// The kind of the configuration store is the one thing this file changes: a session that could not save settings is `ephemeral`.
const store = vi.hoisted(() => ({ kind: 'standard' as 'standard' | 'ephemeral' | 'override' }));
vi.mock('../config/configStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/configStore')>()),
  configStoreKind: vi.fn(() => store.kind),
}));

import { clearApiKey, config, getApiKey, isEnvApproved, listApprovedEnvKeys, loadAllApiKeys, setApiKey, storedKeyOrigins } from '../config/index';
import { defaultProvidersPath } from '../config/providerFile';
import { reloadProviders } from '../config/providerReload';
import { DISPLAY_ORDER, resetProviderSource } from '../config/providerRegistry';
import { templateElement } from '../config/providerSeed';
import { migratedElements } from '../config/providerMigration';
import { parse } from '../providers/index';
import { runProviderCommand } from './providerCommand';
import type { ProviderIO } from './providerCommand';

const KEY = 'sk-FAKE-providerWrite-key-0123456789';
const ENV_VALUE = 'sk-FAKE-providerWrite-env-9876543210';
const file = (): string => defaultProvidersPath();
type Answer = string | null | (() => string | null);

function io(opts: { tty?: boolean; answers?: Answer[]; env?: Record<string, string> } = {}): { io: ProviderIO; out: string[]; err: string[]; asked: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const answers = [...(opts.answers ?? [])];
  return {
    io: {
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      env: opts.env ?? {},
      isTTY: opts.tty ?? false,
      ask: async (question) => {
        asked.push(question);
        const next = answers.shift();
        return typeof next === 'function' ? next() : next ?? null;
      },
      readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }),
    },
    out,
    err,
    asked,
  };
}
async function run(args: string[], opts: Parameters<typeof io>[0] = {}) {
  const t = io(opts);
  const code = await runProviderCommand(args, t.io);
  return { code, out: t.out, err: t.err, asked: t.asked, all: [...t.out, ...t.err].join('\n') };
}
const entry = (protocol: string, address: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ protocol, baseUrl: address, ...extra });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), defaultModel: `${id}-model`, protocols: [entry('openai-chat', `https://${id}.example/v1`)], ...extra });
const text = (): string => readFileSync(file(), 'utf8');
const ids = (): Array<string | null> => parse(text(), { client: 'cli' }).providers.map((p) => p.id);
async function withFile(...providers: unknown[]): Promise<string> {
  const body = `${JSON.stringify({ schemaVersion: 1, providers }, null, 2)}\n`;
  writeFileSync(file(), body);
  await reloadProviders(file(), { reconcile: false });
  return body;
}

const SAVED = ['provider', 'model', 'protocol', 'approvedEnvKeys', 'configuredProviders', 'configuredProviderIds', 'apiKeys'] as const;
const saved: Record<string, unknown> = {};
beforeEach(() => {
  store.kind = 'standard';
  for (const key of SAVED) saved[key] = config.get(key as never);
  config.set('approvedEnvKeys', []);
  config.delete('migratedAddresses');
  rmSync(file(), { force: true });
  rmSync(`${file()}.bak`, { force: true });
  resetProviderSource();
});
afterEach(async () => {
  config.delete('migratedAddresses');
  config.set('customBaseUrl', '');
  config.set('ollamaUrl', 'http://localhost:11434');
  for (const id of ['acme', 'beta', 'deepseek', 'gamma', 'kimi']) await clearApiKey(id);
  for (const key of SAVED) config.set(key as never, saved[key] as never);
  rmSync(file(), { force: true });
  rmSync(`${file()}.bak`, { force: true });
  resetProviderSource();
});

describe('add from flags (O6)', () => {
  it('no file yet: created with the 24 built-in providers and the new one; the preview on stderr, the confirmations on stdout; exactly the typed triple is approved', async () => {
    const r = await run(['add', 'acme', '--name', 'Acme Corp', '--url', 'https://api.acme.example/v1', '--model', 'acme-large', '--env-key', 'ACME_API_KEY', '--yes'], { env: { ACME_API_KEY: ENV_VALUE } });
    expect(r.code).toBe(0);
    expect(ids()).toEqual([...DISPLAY_ORDER, 'acme']);
    expect(JSON.parse(text()).providers[24]).toEqual({ id: 'acme', name: 'Acme Corp', kind: 'generic', envKey: ['ACME_API_KEY'], protocols: [{ protocol: 'openai-chat', baseUrl: 'https://api.acme.example/v1' }], defaultModel: 'acme-large' });
    expect(r.err).toContain(`Add to ${file()} (it does not exist yet):`);
    expect(r.err).toContain('  address (openai-chat): https://api.acme.example/v1');
    expect(r.err).toContain('  will approve (what you typed, for the address you typed): acme https://api.acme.example ACME_API_KEY');
    expect(r.err).toContain(`  ${file()} is created with the 24 built-in providers and this one.`);
    expect(r.out).toEqual([
      `Created ${file()} with the 24 built-in providers and your change.`,
      `Added acme to ${file()}.`,
      'Codeep does not watch providers.json. The TUI rereads it before a run starts from idle; open /provider to review changes.',
      'Approved: acme https://api.acme.example ACME_API_KEY',
      'Store its key with /login.',
    ]);
    // O10 b: nothing else is approved
    expect(listApprovedEnvKeys()).toEqual([{ id: 'acme', origin: 'https://api.acme.example', variable: 'ACME_API_KEY' }]);
    expect(r.all).not.toContain(ENV_VALUE);
    expect(existsSync(`${file()}.bak`)).toBe(false); // a created file has no previous bytes
  });

  it('an existing file: one element added, every other element byte-identical, a .bak of the old file; several --env-key, each approved for the typed address only', async () => {
    const before = await withFile(provider('beta'), { id: 'dead', name: 'D', protocols: [], 'x-future': { keep: true } });
    const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--env-key', 'A_KEY', '--env-key', 'B_KEY', '--yes']);
    expect(r.code).toBe(0);
    const now = JSON.parse(text());
    const old = JSON.parse(before);
    expect(now.providers.slice(0, 2)).toEqual(old.providers);
    expect(readFileSync(`${file()}.bak`, 'utf8')).toBe(before);
    expect(listApprovedEnvKeys()).toEqual([
      { id: 'acme', origin: 'https://acme.example', variable: 'A_KEY' },
      { id: 'acme', origin: 'https://acme.example', variable: 'B_KEY' },
    ]);
  });

  it('the question: only y / Y / yes writes; no, an empty line, EOF and "YES" write nothing (exit 1); without a terminal and without --yes nothing is written', async () => {
    const before = await withFile(provider('beta'));
    for (const answer of ['n', '', null, 'YES', ' y']) {
      const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--env-key', 'A_KEY'], { tty: true, answers: [answer] });
      expect(r.code, JSON.stringify(answer)).toBe(1);
      expect(r.asked).toEqual(['Add acme? [y/N] ']);
      expect(r.err[r.err.length - 1]).toBe('Nothing was written.');
      expect(text()).toBe(before);
      expect(listApprovedEnvKeys()).toEqual([]);
    }
    const noTty = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example']);
    expect(noTty.code).toBe(1);
    expect(noTty.asked).toEqual([]);
    expect(noTty.err[noTty.err.length - 1]).toBe('Nothing was written: this command needs --yes when it cannot ask (stdin is not a terminal).');
    expect(text()).toBe(before);
    for (const answer of ['y', 'Y', 'yes']) {
      await withFile(provider('beta'));
      const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example'], { tty: true, answers: [answer] });
      expect(r.code, answer).toBe(0);
      expect(ids()).toEqual(['beta', 'acme']);
    }
  });

  it('the file changed while the user was deciding: nothing written, NO approval written (the approval comes only after a write that succeeded)', async () => {
    await withFile(provider('beta'));
    const theirs = `${JSON.stringify({ schemaVersion: 1, providers: [provider('beta'), provider('mac')] }, null, 2)}\n`;
    const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--env-key', 'A_KEY'], { tty: true, answers: [() => { writeFileSync(file(), theirs); return 'y'; }] });
    expect(r.code).toBe(1);
    expect(r.err[r.err.length - 1]).toBe('Nothing was written: the file changed while you were deciding; run the command again.');
    expect(text()).toBe(theirs);
    expect(listApprovedEnvKeys()).toEqual([]);
  });

  it('the digest is the command\'s OWN read: a file another program changed after the start of Codeep (the startup state is stale) is written, because the user saw THAT file', async () => {
    await withFile(provider('beta')); // what main() installed at the start
    const now = `${JSON.stringify({ schemaVersion: 1, providers: [provider('beta'), provider('mac')] }, null, 2)}\n`;
    writeFileSync(file(), now); // changed before the command read it: the preview shows this file
    const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--yes']);
    expect(r.code).toBe(0);
    expect(ids()).toEqual(['beta', 'mac', 'acme']);
  });

  it('a file that did not exist when the user decided and exists now: nothing written over it', async () => {
    const theirs = `${JSON.stringify({ schemaVersion: 1, providers: [provider('mac')] }, null, 2)}\n`;
    const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example'], { tty: true, answers: [() => { writeFileSync(file(), theirs); return 'y'; }] });
    expect(r.code).toBe(1);
    expect(r.err[r.err.length - 1]).toMatch(/changed while you were deciding/);
    expect(text()).toBe(theirs);
  });

  // Re-pinned in step 3.6a: the three cases `add openai|ollama|custom` (refused until the migration: "still decided by a setting of Codeep 3") left this list; they are ordinary ids
  // now (the next test).
  it('openai, ollama and custom are added like any other id since the migration (3.6a); the rules of trust hold: only what was typed is approved', async () => {
    await withFile(provider('beta'));
    const r = await run(['add', 'openai', '--name', 'My OpenAI', '--url', 'https://my-proxy.example/v1', '--env-key', 'OPENAI_API_KEY', '--yes'], { env: { OPENAI_API_KEY: ENV_VALUE } });
    expect(r.code).toBe(0);
    expect(ids()).toEqual(['beta', 'openai']);
    expect(listApprovedEnvKeys()).toEqual([{ id: 'openai', origin: 'https://my-proxy.example', variable: 'OPENAI_API_KEY' }]);
    expect(r.all).not.toContain(ENV_VALUE);
    expect(r.all).not.toMatch(/setting of Codeep 3/);
    const plain = await run(['add', 'ollama', '--name', 'Box', '--url', 'http://gpu.example:11434/v1', '--kind', 'ollama', '--yes']);
    expect(plain.code).toBe(0);
    expect(listApprovedEnvKeys()).toHaveLength(1); // nothing typed, nothing approved
    expect((await run(['add', 'custom', '--name', 'C', '--url', 'http://localhost:1', '--yes'])).code).toBe(0);
    expect(ids()).toEqual(['beta', 'openai', 'ollama', 'custom']);
  });

  it('refusals, before anything is written, that never repeat what was typed', async () => {
    const before = await withFile(provider('beta'), { id: 'dead', name: 'D', protocols: [] });
    const cases: Array<[string[], number, RegExp]> = [
      [['add', ENV_VALUE, '--name', 'x', '--url', 'https://x.example'], 1, /not a provider id/],
      [['add', 'Bad_Id', '--name', 'x', '--url', 'https://x.example'], 1, /not a provider id/],
      [['add', 'beta', '--name', 'x', '--url', 'https://x.example'], 1, /beta is already in/],
      [['add', 'dead', '--name', 'x', '--url', 'https://x.example'], 1, /dead is already in/],
      [['add', 'acme', '--name', 'x', '--url', `https://user:${ENV_VALUE}@acme.example`], 1, /user name or a password/],
      [['add', 'acme', '--name', 'x', '--url', `https://acme.example/v1?key=${ENV_VALUE}`], 1, /query/],
      [['add', 'acme', '--name', 'x', '--url', `https://acme.example/v1#${ENV_VALUE}`], 1, /fragment/],
      [['add', 'acme', '--name', 'x', '--url', `ftp://acme.example/${ENV_VALUE}`], 1, /http:\/\/ or https:\/\//],
      [['add', 'acme', '--name', 'x', '--url', ENV_VALUE], 1, /http:\/\/ or https:\/\//],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', '--env-key', ENV_VALUE], 1, /not the name of an environment variable/],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', '--env-key', 'lower_case'], 1, /not the name of an environment variable/],
      [['add', 'acme', '--name', 'a\u001b[2Jb', '--url', 'https://acme.example'], 1, /control or invisible/],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', '--protocol', 'openai-responses'], 1, /--protocol is one of/],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', '--kind', 'magic'], 1, /--kind is one of/],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', '--model', 'two words'], 1, /default model/],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', '--model', 'm\u202e1'], 1, /default model/],
      [['add', 'acme', '--url', 'https://acme.example'], 2, /needs --name and --url/],
      [['add', 'acme', '--name', 'x', '--url', 'https://acme.example', `--key=${ENV_VALUE}`], 2, /^Unknown option/],
      [['add', 'acme', '--name', 'x', '--name', 'y', '--url', 'https://acme.example'], 2, /given twice/],
    ];
    for (const [args, code, message] of cases) {
      const r = await run([...args, '--yes']);
      expect(r.code, args.join(' ')).toBe(code);
      expect(r.all, args.join(' ')).toMatch(message);
      expect(r.all, args.join(' ')).not.toContain(ENV_VALUE);
      expect(r.out, args.join(' ')).toEqual([]);
    }
    expect(text()).toBe(before);
    expect(listApprovedEnvKeys()).toEqual([]);
  });

  it('no file yet: a built-in id is refused (it is in the file the command would create)', async () => {
    const r = await run(['add', 'deepseek', '--name', 'x', '--url', 'https://x.example', '--yes']);
    expect(r).toMatchObject({ code: 1 });
    expect(r.all).toContain('deepseek is one of the built-in providers the file starts with');
    expect(existsSync(file())).toBe(false);
  });

  it('a session that cannot save settings: refused BEFORE writing when an approval would be written; without --env-key it writes', async () => {
    const before = await withFile(provider('beta'));
    store.kind = 'ephemeral';
    const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--env-key', 'A_KEY', '--yes']);
    expect(r.code).toBe(1);
    expect(r.all).toMatch(/cannot save settings/);
    expect(text()).toBe(before);
    expect((await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--yes'])).code).toBe(0);
    expect(ids()).toEqual(['beta', 'acme']);
  });

  it('a session that cannot save settings and NO file yet: add, set-url and remove are refused, nothing is created (the file would freeze default addresses: verification VC-1)', async () => {
    store.kind = 'ephemeral';
    for (const args of [['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--yes'], ['set-url', 'custom', 'http://gpu.example:8000/v1', '--yes'], ['remove', 'deepseek', '--yes']]) {
      const r = await run(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.all, args.join(' ')).toContain('does not exist yet, and this session cannot read your settings');
      expect(existsSync(file()), args.join(' ')).toBe(false);
    }
    store.kind = 'standard';
    expect((await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--yes'])).code).toBe(0);
    expect(existsSync(file())).toBe(true);
  });

  it('an http:// address that is not on this computer: a warning in the preview; a loopback one: none', async () => {
    await withFile(provider('beta'));
    const plain = await run(['add', 'acme', '--name', 'Acme', '--url', 'http://acme.example/v1', '--yes']);
    expect(plain.err).toContain('  warning: http://acme.example/v1 is http:// and not on this computer: a key sent there travels unencrypted.');
    const local = await run(['add', 'local', '--name', 'Local', '--url', 'http://127.0.0.1:8080/v1', '--kind', 'ollama', '--yes']);
    expect(local.all).not.toContain('warning');
    expect(local.out).not.toContain('Store its key with /login.'); // kind ollama: auth none
  });
});

describe('add --template (O6, SCHEMA 16.3)', () => {
  it('under a NEW id: the template under that id, and the template\'s variables approved for the template\'s address (said in the preview)', async () => {
    await withFile(provider('beta'));
    const r = await run(['add', '--template', 'deepseek', 'my-deepseek', '--yes']);
    expect(r.code).toBe(0);
    const added = JSON.parse(text()).providers[1];
    expect(added).toEqual({ ...(templateElement('deepseek') as Record<string, unknown>), id: 'my-deepseek' });
    expect(r.err).toContain('  will approve (the template\'s variables for the template\'s address): my-deepseek https://api.deepseek.com DEEPSEEK_API_KEY');
    expect(listApprovedEnvKeys()).toEqual([{ id: 'my-deepseek', origin: 'https://api.deepseek.com', variable: 'DEEPSEEK_API_KEY' }]);
    expect(isEnvApproved('my-deepseek', 'https://evil.example', 'DEEPSEEK_API_KEY')).toBe(false);
  });

  it('under its OWN id (the way back for a built-in provider somebody removed): nothing to approve, it is approved at its own address already', async () => {
    await withFile(provider('beta'));
    const r = await run(['add', '--template', 'deepseek', '--yes']);
    expect(r.code).toBe(0);
    expect(JSON.parse(text()).providers[1]).toEqual(templateElement('deepseek'));
    expect(r.err).toContain('  its variables need no approval at the built-in address');
    expect(listApprovedEnvKeys()).toEqual([]);
    expect(isEnvApproved('deepseek', 'https://api.deepseek.com', 'DEEPSEEK_API_KEY')).toBe(true);
  });

  // Re-pinned in step 3.6a: `add --template openai` under its own id was refused (OPENAI_BASE_URL still decided its address); it is the way back for a removed openai now.
  it('refused: a template that is no built-in, an id already there, flags mixed in; openai under its own id is the way back since the migration', async () => {
    const before = await withFile(provider('beta'));
    expect((await run(['add', '--template', 'acme', '--yes'])).code).toBe(1);
    expect((await run(['add', '--template', 'deepseek', 'beta', '--yes'])).all).toMatch(/beta is already in/);
    expect((await run(['add', '--template', 'deepseek', '--name', 'x', '--yes'])).code).toBe(2);
    expect(text()).toBe(before);
    const own = await run(['add', '--template', 'openai', '--yes']);
    expect(own.code).toBe(0);
    expect(JSON.parse(text()).providers[1]).toEqual(templateElement('openai'));
    expect(listApprovedEnvKeys()).toEqual([]);
    expect((await run(['add', '--template', 'openai', 'my-openai', '--yes'])).code).toBe(0);
  });
});

describe('remove (O9)', () => {
  it('removes one provider; its keys and approvals stay, and the preview says how to remove them', async () => {
    await withFile(provider('acme', { envKey: ['A_KEY'] }), provider('beta'));
    config.set('provider', 'beta');
    await setApiKey(KEY, 'acme', 'https://acme.example');
    config.set('approvedEnvKeys', [{ id: 'acme', origin: 'https://acme.example', variable: 'A_KEY' }]);
    const r = await run(['remove', 'acme', '--yes']);
    expect(r.code).toBe(0);
    expect(ids()).toEqual(['beta']);
    expect(r.err).toContain('  Its stored keys and approvals stay: remove a key with /logout, an approval with codeep keys revoke.');
    expect(r.out).toEqual([`Removed acme (#0) from ${file()}.`, 'Codeep does not watch providers.json. The TUI rereads it before a run starts from idle; open /provider to review changes.']);
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
    expect(listApprovedEnvKeys()).toHaveLength(1);
    expect(r.all).not.toContain(KEY);
  });

  it('the ACTIVE provider: the preview says what Codeep switches to, and after the write it switches and says so once (stderr)', async () => {
    await withFile(provider('acme'), { id: 'dead', name: 'D', protocols: [] }, provider('beta'));
    config.set('provider', 'acme');
    config.set('model', 'acme-model');
    const r = await run(['remove', 'acme', '--yes']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('  acme is the active provider: Codeep will switch to beta.');
    expect(r.err.filter((l) => l.startsWith('Codeep switched'))).toEqual([`Codeep switched from acme (acme-model) to beta (beta-model): acme is not in ${file()}.`]);
    expect(config.get('provider')).toBe('beta');
    expect(r.out.join('\n')).not.toContain('Codeep switched');
  });

  it('duplicates: the first of two is refused with the way out; the later one goes by --position; a stale position is refused', async () => {
    await withFile(provider('acme'), provider('beta'), provider('acme', { name: 'Shadow' }));
    const first = await run(['remove', 'acme', '--yes']);
    expect(first.code).toBe(1);
    expect(first.all).toContain('remove that one first (codeep provider remove acme --position 2)');
    const stale = await run(['remove', 'acme', '--position', '1', '--yes']);
    expect(stale.code).toBe(1);
    expect(stale.all).toContain('The provider at #1 is not acme');
    const shadow = await run(['remove', 'acme', '--position', '2', '--yes']);
    expect(shadow.code).toBe(0);
    expect(shadow.err).toContain('  #2 acme  SHADOW  (a later duplicate that is not used)'.replace('SHADOW', 'Shadow'));
    expect(JSON.parse(text()).providers.map((p: { name: string }) => p.name)).toEqual(['ACME', 'BETA']);
    expect((await run(['remove', 'acme', '--position', 'x', '--yes'])).code).toBe(1);
  });

  it('the last provider: an explicit warning, and the file keeps an empty list (a deliberate empty setup)', async () => {
    await withFile(provider('beta'));
    config.set('provider', 'z.ai');
    const r = await run(['remove', 'beta', '--yes']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('  warning: this removes the last provider. Codeep will have no provider to use until you add one.');
    expect(JSON.parse(text()).providers).toEqual([]);
  });

  it('no file yet: removing a built-in provider creates the file with the other 23', async () => {
    config.set('provider', 'z.ai');
    const r = await run(['remove', 'deepseek', '--yes']);
    expect(r.code).toBe(0);
    expect(ids()).toEqual(DISPLAY_ORDER.filter((id) => id !== 'deepseek'));
    expect(r.out[0]).toBe(`Created ${file()} with the 24 built-in providers and your change.`);
  });

  it('without a terminal and without --yes nothing is removed; an id that is not there is said so', async () => {
    const before = await withFile(provider('acme'), provider('beta'));
    expect((await run(['remove', 'acme'])).code).toBe(1);
    expect(text()).toBe(before);
    const missing = await run(['remove', 'nope', '--yes']);
    expect(missing.code).toBe(1);
    expect(missing.all).toContain(`nope is not in ${file()}.`);
  });
});

describe('set-url (O8, O12)', () => {
  it('changes the address of the one entry; approvals do not follow: the exact command for the new address is printed for a set variable', async () => {
    await withFile(provider('acme', { envKey: ['A_KEY'] }), provider('beta'));
    config.set('provider', 'beta');
    config.set('approvedEnvKeys', [{ id: 'acme', origin: 'https://acme.example', variable: 'A_KEY' }]);
    const r = await run(['set-url', 'acme', 'https://proxy.example/v1', '--yes'], { env: { A_KEY: ENV_VALUE } });
    expect(r.code).toBe(0);
    expect(JSON.parse(text()).providers[0].protocols[0].baseUrl).toBe('https://proxy.example/v1');
    expect(r.err).toContain('  Approvals of A_KEY belong to an address: those for https://acme.example do not follow, https://proxy.example needs its own.');
    expect(r.out).toContain('A_KEY is set: approve it for the new address with: codeep keys approve acme https://proxy.example A_KEY');
    expect(isEnvApproved('acme', 'https://proxy.example', 'A_KEY')).toBe(false);
    expect(listApprovedEnvKeys()).toEqual([{ id: 'acme', origin: 'https://acme.example', variable: 'A_KEY' }]);
    expect(r.all).not.toContain(ENV_VALUE);
  });

  it('several entries: --protocol is required, and the RAW position is the entry in use (an earlier broken entry of that protocol is not touched)', async () => {
    const twoEntries = provider('acme', { protocols: [entry('openai-chat', 'ftp://broken'), entry('anthropic', 'https://acme.example'), entry('openai-chat', 'https://acme.example/v1')] });
    await withFile(twoEntries);
    config.set('provider', 'z.ai');
    expect((await run(['set-url', 'acme', 'https://new.example/v1', '--yes'])).code).toBe(2);
    const r = await run(['set-url', 'acme', '--protocol', 'openai-chat', 'https://new.example/v1', '--yes']);
    expect(r.code).toBe(0);
    expect(JSON.parse(text()).providers[0].protocols.map((e: { baseUrl: string }) => e.baseUrl)).toEqual(['ftp://broken', 'https://acme.example', 'https://new.example/v1']);
    expect((await run(['set-url', 'acme', '--protocol', 'gemini', 'https://x.example', '--yes'])).code).toBe(1);
  });

  it('the stored key: --yes alone does NOT move it (O10 c); the preview and the confirmation say where it stays', async () => {
    await withFile(provider('acme'));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const r = await run(['set-url', 'acme', 'https://proxy.example/v1', '--yes']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('  A key of acme is stored for https://acme.example. It is NOT moved unless you say so (--yes alone never moves it).');
    expect(r.out).toContain('The stored key of acme stays at https://acme.example. Move it with codeep provider set-url ... --move-key next time, or store one for https://proxy.example with /login.');
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
    expect(getApiKey('acme', 'https://proxy.example')).toBe('');
  });

  it('--move-key moves it (after the write): copy, read back, delete that one record; the cache knows at once', async () => {
    await withFile(provider('acme'));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const r = await run(['set-url', 'acme', 'https://proxy.example/v1', '--yes', '--move-key']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Moved the stored key of acme from https://acme.example to https://proxy.example.');
    expect(storedKeyOrigins('acme')).toEqual(['https://proxy.example']);
    expect(getApiKey('acme', 'https://proxy.example')).toBe(KEY);
    expect(getApiKey('acme', 'https://acme.example')).toBe('');
    expect(r.all).not.toContain(KEY);
  });

  it('--yes on a terminal: the write is not asked, and the key question is not asked either (the key stays)', async () => {
    await withFile(provider('acme'));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const r = await run(['set-url', 'acme', 'https://proxy.example/v1', '--yes'], { tty: true, answers: ['y', 'y'] });
    expect(r.code).toBe(0);
    expect(r.asked).toEqual([]);
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
  });

  it('asked on a terminal: the key moves only on a "y" to ITS question; n / EOF leave it', async () => {
    for (const [answers, moved] of [[['y', 'y'], true], [['y', 'n'], false], [['y', null], false], [['y', 'YES'], false]] as const) {
      await withFile(provider('acme'));
      await clearApiKey('acme');
      await setApiKey(KEY, 'acme', 'https://acme.example');
      const r = await run(['set-url', 'acme', 'https://proxy.example/v1'], { tty: true, answers: [...answers] });
      expect(r.code).toBe(0);
      expect(r.asked).toEqual(['Change the address of acme? [y/N] ', 'Move the stored key of acme from https://acme.example to https://proxy.example? [y/N] ']);
      expect(storedKeyOrigins('acme'), JSON.stringify(answers)).toEqual([moved ? 'https://proxy.example' : 'https://acme.example']);
    }
  });

  it('no offer when another entry still uses the old address, or when the new address has a key already', async () => {
    await withFile(provider('acme', { protocols: [entry('openai-chat', 'https://acme.example/v1'), entry('anthropic', 'https://acme.example')] }));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const shared = await run(['set-url', 'acme', '--protocol', 'anthropic', 'https://other.example', '--yes', '--move-key']);
    expect(shared.err).toContain('  The key stored for https://acme.example stays there: another entry of acme still uses that address.');
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
    await withFile(provider('acme'));
    await setApiKey('sk-FAKE-other-0000000000', 'acme', 'https://proxy.example');
    const taken = await run(['set-url', 'acme', 'https://proxy.example/v1', '--yes', '--move-key']);
    expect(taken.err).toContain('  A key is already stored for https://proxy.example; the key for https://acme.example stays where it is.');
    expect(getApiKey('acme', 'https://proxy.example')).toBe('sk-FAKE-other-0000000000');
  });

  it('retained unknown entries require explicit targeting and prevent moving a possibly shared key', async () => {
    const sibling = { protocol: 'future-wire', baseUrl: 'https://acme.example/shared', future: 'keep' };
    const before = await withFile(provider('acme', { protocols: [entry('openai-chat', 'https://acme.example/v1'), sibling] }));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const implicit = await run(['set-url', 'acme', 'https://other.example', '--yes', '--move-key']);
    expect(implicit.code).toBe(2);
    expect(implicit.err.join(' ')).toContain('--protocol');
    expect(text()).toBe(before);
    const explicit = await run(['set-url', 'acme', 'https://other.example', '--protocol', 'openai-chat'], { tty: true, answers: ['y', 'y'] });
    expect(explicit.code).toBe(0);
    expect(explicit.asked).toHaveLength(1);
    expect(explicit.err.join(' ')).toContain('cannot be verified');
    expect(JSON.parse(text()).providers[0].protocols[1]).toEqual(sibling);
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
  });

  it('the write fails (the file changed while deciding): the key is NOT moved', async () => {
    await withFile(provider('acme'));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const theirs = `${JSON.stringify({ schemaVersion: 1, providers: [provider('acme'), provider('mac')] }, null, 2)}\n`;
    const r = await run(['set-url', 'acme', 'https://proxy.example/v1', '--move-key'], { tty: true, answers: [() => { writeFileSync(file(), theirs); return 'y'; }] });
    expect(r.code).toBe(1);
    expect(r.err[r.err.length - 1]).toMatch(/changed while you were deciding/);
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
  });

  it('a key of Codeep 3 (not adopted yet) is seen: the keys are loaded BEFORE the records are looked at (O12), and the move does not come back at the next start', async () => {
    await withFile(templateElement('kimi'));
    config.set('provider', 'z.ai');
    config.set('configuredProviderIds', ['kimi']);
    config.set('apiKeys', { ...(config.get('apiKeys') as Record<string, string>), kimi: KEY }); // the 3.x plaintext record apiKeys[<id>]
    expect(storedKeyOrigins('kimi')).toEqual([]);
    const r = await run(['set-url', 'kimi', 'https://proxy.example', '--yes', '--move-key']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Moved the stored key of kimi from https://api.kimi.com to https://proxy.example.');
    expect(storedKeyOrigins('kimi')).toEqual(['https://proxy.example']);
    await loadAllApiKeys();
    expect(storedKeyOrigins('kimi')).toEqual(['https://proxy.example']);
    expect(getApiKey('kimi', 'https://api.kimi.com')).toBe('');
  });

  // Re-pinned in step 3.6a: `set-url custom|openai` were refused here (a setting of Codeep 3 decided the address); they are allowed now (the next test).
  it('set-url on custom and openai works since the migration; the key and the approvals do NOT follow the address (3.5b2 O8 still holds)', async () => {
    await withFile(provider('acme'), templateElement('custom'), templateElement('openai'));
    const r = await run(['set-url', 'custom', 'http://gpu.example:9000/v1', '--yes']);
    expect(r.code).toBe(0);
    expect(r.all).not.toMatch(/setting of Codeep 3/);
    const o = await run(['set-url', 'openai', '--protocol', 'openai-chat', 'https://proxy.example/v1', '--yes'], { env: { OPENAI_API_KEY: ENV_VALUE } });
    expect(o.code).toBe(0);
    expect(listApprovedEnvKeys()).toEqual([]);
    expect(o.all).toContain('codeep keys approve openai https://proxy.example OPENAI_API_KEY');
    expect(o.all).not.toContain(ENV_VALUE);
    const raw = JSON.parse(text()).providers as Array<{ id: string; protocols: Array<{ protocol: string; baseUrl: string }> }>;
    expect(raw.find((p) => p.id === 'custom')!.protocols[0].baseUrl).toBe('http://gpu.example:9000/v1');
    expect(raw.find((p) => p.id === 'openai')!.protocols.map((e) => e.baseUrl)).toEqual(['https://proxy.example/v1', 'https://api.openai.com/v1']);
  });

  it('refused: a disabled provider, the same address, a bad address (not repeated), an id that is not there', async () => {
    const before = await withFile(provider('acme'), { id: 'dead', name: 'D', protocols: [entry('quantum', 'https://q.example')] }, templateElement('custom'));
    const cases: Array<[string[], RegExp]> = [
      [['set-url', 'dead', 'https://x.example'], /dead is disabled in .*needs protocol quantum/],
      [['set-url', 'acme', 'https://acme.example/v1/'], /already has that address/],
      [['set-url', 'acme', `https://acme.example/?k=${ENV_VALUE}`], /query/],
      [['set-url', 'nope', 'https://x.example'], /nope is not in/],
    ];
    for (const [args, message] of cases) {
      const r = await run([...args, '--yes']);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.all, args.join(' ')).toMatch(message);
      expect(r.all).not.toContain(ENV_VALUE);
    }
    expect(text()).toBe(before);
  });

  it('the active provider: the providers are read again (reconcile), nothing switches when the provider stays usable', async () => {
    await withFile(provider('acme'), provider('beta'));
    config.set('provider', 'acme');
    const r = await run(['set-url', 'acme', 'https://proxy.example/v1', '--yes']);
    expect(r.code).toBe(0);
    expect(config.get('provider')).toBe('acme');
    expect(r.all).not.toContain('Codeep switched');
  });
});

describe('review of 3.5b2: the writing commands', () => {
  const LITERAL = 'sk-test-write-LITERAL-0004';
  const leaky = (): Record<string, unknown> => provider('leaky', { apiKey: LITERAL });
  const hdr = (): Record<string, unknown> => provider('hdr', { protocols: [entry('openai-chat', 'https://hdr.example/v1'), { protocol: 'openai-realtime', baseUrl: 'https://hdr.example/rt', headers: { Authorization: `Bearer ${LITERAL}` } }] });
  const WARN = (at: number, id: string): string => `  warning: #${at} ${id} holds key material (the value is not shown): this change keeps it in the file and copies it into providers.json.bak; take it out of the file by hand.`;

  it('C-CV6: key material already in the file is said before the question by add, remove of another provider and set-url; never the value', async () => {
    await withFile(provider('beta'), leaky(), hdr());
    const added = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example/v1', '--yes']);
    expect(added.code).toBe(0);
    expect(added.err).toEqual(expect.arrayContaining([WARN(1, 'leaky'), WARN(2, 'hdr')]));
    const removed = await run(['remove', 'beta', '--yes']);
    expect(removed.code).toBe(0);
    // the positions of the file the user sees in this preview (beta is still #0 there)
    expect(removed.err).toEqual(expect.arrayContaining([WARN(1, 'leaky'), WARN(2, 'hdr')]));
    const moved = await run(['set-url', 'hdr', '--protocol', 'openai-chat', 'https://hdr2.example/v1', '--yes']);
    expect(moved.err).toEqual(expect.arrayContaining([WARN(0, 'leaky'), WARN(1, 'hdr')]));
    for (const r of [added, removed, moved]) expect(r.all).not.toContain(LITERAL);
  });

  it('C-CV6: removing the element that holds the key says that the backup keeps it until the next change', async () => {
    await withFile(provider('beta'), leaky());
    const r = await run(['remove', 'leaky', '--yes']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('  #1 leaky holds key material (the value is not shown): it leaves the file, but providers.json.bak keeps the previous bytes, with that key, until the next change; delete providers.json.bak by hand.');
    expect(r.all).not.toContain(LITERAL);
  });

  // Re-pinned in step 3.6a: C-CV2 of 3.5b2 said that a removed openai/ollama/custom could not be added back before the migration; after it, it can, and nothing says otherwise.
  it('C-CV2 after the migration: removing ollama says no such note, and the template adds it back', async () => {
    await withFile(provider('beta'), provider('ollama'));
    const r = await run(['remove', 'ollama', '--yes']);
    expect(r.code).toBe(0);
    expect(r.all).not.toMatch(/cannot be added back|setting of Codeep 3/);
    expect((await run(['add', '--template', 'ollama', '--yes'])).code).toBe(0);
    expect(ids()).toEqual(['beta', 'ollama']);
  });

  it('C-CV4: set-url on a provider this client disables for an identifier names THAT reason, not the typed address', async () => {
    const body = await withFile(provider('bad', { defaultModel: 'm\u001b[2J' }));
    const r = await run(['set-url', 'bad', 'https://bad2.example/v1', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toMatch(/^Nothing was written: bad is disabled in .*\(its default model holds control or invisible characters\); fix the file first\.$/m);
    expect(text()).toBe(body);
  });

  it('C-CV1: add --protocol gemini is refused before anything is written (this client does not implement it); the list names what it takes', async () => {
    await withFile(provider('beta'));
    const r = await run(['add', 'gem', '--name', 'Gem', '--url', 'https://gem.example/v1', '--protocol', 'gemini', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('--protocol is one of openai-chat, anthropic.');
    expect(ids()).toEqual(['beta']);
  });

  it('K-1: a target written by a newer version of Codeep is refused by every writing command with that sentence, and not touched', async () => {
    const body = JSON.stringify({ schemaVersion: 2, providers: [provider('beta')] }, null, 2);
    writeFileSync(file(), body);
    const want = /^Nothing was written: .* was written by a newer version of Codeep; this version only reads it\.$/m;
    for (const args of [
      ['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example/v1', '--yes'],
      ['remove', 'beta', '--yes'],
      ['set-url', 'beta', 'https://beta2.example/v1', '--yes'],
    ]) {
      const r = await run(args);
      expect(r.code, args[0]).toBe(1);
      expect(r.err.join('\n'), args[0]).toMatch(want);
      expect(text()).toBe(body);
    }
  });

  it('B-1: Ctrl-C at the key question of set-url stops the command: the file is not written and the key does not move', async () => {
    const body = await withFile(provider('acme'));
    await setApiKey(KEY, 'acme', 'https://acme.example');
    const t = io({ tty: true });
    let interrupted = false;
    const answers: Array<string | null> = ['y', null];
    t.io.ask = async () => { const next = answers.shift() ?? null; if (next === null) interrupted = true; return next; };
    t.io.interrupted = () => interrupted;
    const code = await runProviderCommand(['set-url', 'acme', 'https://acme2.example/v1'], t.io);
    expect(code).toBe(1);
    expect(t.err).toContain('Nothing was written.');
    expect(text()).toBe(body);
    expect(storedKeyOrigins('acme')).toEqual(['https://acme.example']);
  });
});

// Re-pinned in step 3.6a: the seed was allTemplateElements() in DECLARATION_ORDER (3.5b2 O4e). It is now the migration's own output (O2: one function makes a new file), in the order of
// the 3.x menus (O3), with the addresses of the 3.x settings, and a command that creates the file records and approves exactly as the migration does.
describe('the seed of a file the command creates is the migration (step 3.6a O2)', () => {
  it('without a 3.x setting: the 24 templates, in DISPLAY_ORDER, each equal to its template', async () => {
    await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--yes']);
    const providers = JSON.parse(text()).providers as unknown[];
    expect(providers.slice(0, 24)).toEqual(migratedElements({}).elements);
    expect(providers.slice(0, 24).map((p) => (p as { id: string }).id)).toEqual([...DISPLAY_ORDER]);
    expect(providers.slice(0, 24).every((p) => JSON.stringify(p) === JSON.stringify(templateElement((p as { id: string }).id)))).toBe(true);
  });

  it('with OPENAI_BASE_URL, customBaseUrl and ollamaUrl: the created file carries them, the record is written and the proxy is approved; the sentence names the settings', async () => {
    config.set('customBaseUrl', 'http://gpu.example:8000/v1');
    config.set('ollamaUrl', 'http://o.example:11434');
    const env = { OPENAI_BASE_URL: 'https://proxy.example:8443/v1' };
    const r = await run(['add', 'acme', '--name', 'Acme', '--url', 'https://acme.example', '--yes'], { env });
    expect(r.code).toBe(0);
    const providers = JSON.parse(text()).providers as unknown[];
    expect(providers.slice(0, 24)).toEqual(migratedElements({ openaiBaseUrl: env.OPENAI_BASE_URL, customBaseUrl: 'http://gpu.example:8000/v1', ollamaUrl: 'http://o.example:11434' }).elements);
    const chat = (id: string): string => ((providers.find((p) => (p as { id: string }).id === id) as { protocols: Array<{ protocol: string; baseUrl: string }> }).protocols.find((e) => e.protocol === 'openai-chat')!.baseUrl);
    expect([chat('openai'), chat('custom'), chat('ollama')]).toEqual(['https://proxy.example:8443/v1', 'http://gpu.example:8000/v1', 'http://o.example:11434/v1']);
    expect(config.get('migratedAddresses')).toMatchObject({ openai: 'https://proxy.example:8443/v1', custom: 'http://gpu.example:8000/v1', ollama: 'http://o.example:11434/v1' });
    expect(isEnvApproved('openai', 'https://proxy.example:8443', 'OPENAI_API_KEY')).toBe(true);
    expect(r.out[0]).toBe(`Created ${file()} with the 24 built-in providers (from your Codeep 3 settings: OPENAI_BASE_URL \u2192 openai (https://proxy.example:8443), customBaseUrl \u2192 custom (http://gpu.example:8000), ollamaUrl \u2192 ollama (http://o.example:11434)) and your change.`);
  });

  it('a refused setting is said after the create, except for the id the command itself just set (verification VC-2)', async () => {
    config.set('customBaseUrl', 'gpu-box:8000');
    const env = { OPENAI_BASE_URL: 'https://proxy.example:8443/v1?api-version=1' };
    const setOpenai = await run(['set-url', 'openai', '--protocol', 'openai-chat', 'https://proxy2.example/v1', '--yes'], { env });
    expect(setOpenai.code).toBe(0);
    expect(setOpenai.err.join('\n')).not.toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts');
    expect(setOpenai.err.join('\n')).toContain('customBaseUrl is not an address Codeep 4 accepts: custom keeps http://localhost:8000/v1;');
  });

  it('a command that writes nothing (a refused add) records and approves nothing', async () => {
    const env = { OPENAI_BASE_URL: 'https://proxy.example:8443/v1' };
    const r = await run(['add', 'z.ai', '--name', 'Dup', '--url', 'https://dup.example', '--yes'], { env });
    expect(r.code).toBe(1);
    expect(existsSync(file())).toBe(false);
    expect(config.get('migratedAddresses')).toBeUndefined();
    expect(isEnvApproved('openai', 'https://proxy.example:8443', 'OPENAI_API_KEY')).toBe(false);
  });
});
