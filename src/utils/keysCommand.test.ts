import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The kind of the configuration store is the one thing this file changes: a session that could not save settings is `ephemeral`.
const store = vi.hoisted(() => ({ kind: 'standard' as 'standard' | 'ephemeral' | 'override' }));
vi.mock('../config/configStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/configStore')>()),
  configStoreKind: vi.fn(() => store.kind),
}));

import { config, getApiKey, isEnvApproved, listApprovedEnvKeys, loadApiKey } from '../config/index';
import { envApprovalNotice, KEYS_USAGE, runKeysCommand } from './keysCommand';
import { approveCommand } from '../config/keyApproval';
import type { KeysIO } from './keysCommand';
import { sourceOfElements } from '../config/providerFile';
import { migratedElements } from '../config/providerMigration';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';

const SECRET = 'sk-FAKE-keysCommand-0123456789-DO-NOT-PRINT';
const PROXY = 'http://proxy.example.test';

function io(): { io: KeysIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { log: (l) => out.push(l), error: (l) => err.push(l), env: process.env }, out, err };
}

const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  store.kind = 'standard';
  for (const name of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_API_KEY', 'ZAI_API_KEY', 'ZHIPUAI_API_KEY']) { saved[name] = process.env[name]; delete process.env[name]; }
  config.set('approvedEnvKeys', []);
  config.set('provider', 'openai');
  config.set('protocol', 'openai');
});
afterEach(() => {
  resetProviderSource();
  for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  config.set('approvedEnvKeys', []);
});

/**
 * openai at the proxy, as the providers file holds it (step 3.6a O6: until then these tests set OPENAI_BASE_URL, which is not followed any more; the address is the file's). No
 * approval comes with it: the variable is not read for the proxy until the user approves it, which is what these tests are about.
 */
function proxyFile(): void {
  setProviderSource(sourceOfElements(migratedElements({ openaiBaseUrl: `${PROXY}/v1` }).elements));
}

describe('codeep keys approve / revoke / list (decisions L5, L8)', () => {
  it('approve writes the triple to the configuration, prints it back and never the value; then the variable supplies the key for THAT address only', async () => {
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    expect(getApiKey('openai', PROXY)).toBe(''); // not approved: the variable is not read for a proxy
    const run = io();
    expect(await runKeysCommand(['approve', 'openai', `${PROXY}/v1/ignored`, 'OPENAI_API_KEY'], run.io)).toBe(0);
    expect(run.out).toEqual([`Approved: openai ${PROXY} OPENAI_API_KEY`]);
    expect(run.err).toEqual([]);
    expect(listApprovedEnvKeys()).toEqual([{ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' }]);
    expect(isEnvApproved('openai', PROXY, 'OPENAI_API_KEY')).toBe(true);
    expect(getApiKey('openai', PROXY)).toBe(SECRET);
    // another origin, another variable, another provider: new triples
    expect(getApiKey('openai', 'http://other.example.test')).toBe('');
    expect(isEnvApproved('openai', PROXY, 'ANTHROPIC_API_KEY')).toBe(false);
    expect(isEnvApproved('custom', PROXY, 'OPENAI_API_KEY')).toBe(false);
    expect([...run.out, ...run.err].join('\n')).not.toContain(SECRET);
  });

  it('approve refuses a variable the provider does not read, even a well-formed one that is set', async () => {
    process.env.OPENAI_API_KEY = SECRET;
    const run = io();
    expect(await runKeysCommand(['approve', 'openai', PROXY, 'AWS_SECRET_ACCESS_KEY'], run.io)).toBe(1);
    expect(run.err.join('\n')).toBe('The third word is not one of the variables openai reads (OPENAI_API_KEY).');
    expect(await runKeysCommand(['approve', 'openai', PROXY, 'ANTHROPIC_API_KEY'], io().io)).toBe(1);
    expect(listApprovedEnvKeys()).toEqual([]);
  });

  it('approve refuses an address that has no origin, a name that is not a variable, a provider it does not know, and the wrong number of words', async () => {
    for (const [args, code] of [
      [['approve', 'openai', 'not a url', 'OPENAI_API_KEY'], 1],
      [['approve', 'openai', 'ftp://proxy.example.test', 'OPENAI_API_KEY'], 1],
      [['approve', 'openai', PROXY, 'openai_api_key'], 1],
      [['approve', 'openai', PROXY, 'OPENAI_API_KEY; rm -rf /'], 1],
      [['approve', 'no-such-provider', PROXY, 'OPENAI_API_KEY'], 1],
      [['approve', 'constructor', PROXY, 'OPENAI_API_KEY'], 1],
      [['approve', 'openai@evil', PROXY, 'OPENAI_API_KEY'], 1],
      [['approve', 'openai', PROXY], 2],
      [['approve', 'openai', PROXY, 'OPENAI_API_KEY', 'extra'], 2],
      [['approve'], 2],
    ] as const) {
      const run = io();
      expect(await runKeysCommand([...args], run.io), JSON.stringify(args)).toBe(code);
      expect(run.out).toEqual([]);
    }
    expect(listApprovedEnvKeys()).toEqual([]);
    // each refusal says its own reason (not another check's)
    const reason = async (args: string[]): Promise<string> => { const run = io(); await runKeysCommand(args, run.io); return run.err.join('\n'); };
    expect(await reason(['approve', 'openai', 'not a url', 'OPENAI_API_KEY'])).toBe('The second word is not an http or https address.');
    expect(await reason(['approve', 'openai', 'ftp://x.test', 'OPENAI_API_KEY'])).toBe('The second word is not an http or https address.');
    expect(await reason(['approve', 'no-such-provider', PROXY, 'OPENAI_API_KEY'])).toMatch(/^The first word is not a provider this version knows \(.*\bopenai\b.*\)\.$/);
    expect(await reason(['approve', 'openai', PROXY, 'openai_api_key'])).toBe('The third word is not the name of an environment variable (capital letters, digits and underscores).');
  });

  it('a refusal echoes NOTHING the user typed (review G-1): not a key pasted in any position, not a variable the shell expanded, not an escape sequence', async () => {
    // A key-like string of several lengths (below, at and above the old cut-off of 60 characters) in every position a word can stand in, and as the sub-command.
    for (const length of [20, 60, 61, 164]) {
      const key = `sk-FAKE-G1-${'a1B2c3D4e5F6'.repeat(20)}`.slice(0, length);
      const wide = key.toUpperCase().replace(/[^A-Z0-9_]/g, 'X'); // shaped like a variable name, but not one of the provider's
      const attempts: string[][] = [
        ['approve', key, PROXY, 'OPENAI_API_KEY'], // the provider id
        ['approve', 'openai', key, 'OPENAI_API_KEY'], // the address
        ['approve', 'openai', PROXY, key], // the variable: not a name
        ['approve', 'openai', PROXY, wide], // the variable: a name, but not the provider's
        ['revoke', key, PROXY, 'OPENAI_API_KEY'],
        ['revoke', 'openai', PROXY, wide],
        [key], // the sub-command
        [key, 'openai', PROXY, 'OPENAI_API_KEY'],
        ['approve', 'openai', `ftp://user:${key}@host.test`, 'OPENAI_API_KEY'], // an address with credentials that is refused
      ];
      for (const args of attempts) {
        const run = io();
        await runKeysCommand(args, run.io);
        const everything = [...run.out, ...run.err].join('\n');
        expect(everything, `${length} chars: ${args[0]}`).not.toContain(key.slice(0, 16));
        expect(everything, `${length} chars: ${args[0]}`).not.toContain(wide.slice(0, 16));
      }
    }
    // and an escape sequence or a line break in a word cannot reach the terminal as itself, because nothing typed is printed at all
    const run = io();
    await runKeysCommand(['approve', 'openai', `${PROXY}`, 'OPENAI\u001b[2J\nKEY'], run.io);
    const text = run.err.join('\n');
    expect(text).not.toContain('\u001b');
    expect(text).not.toContain('OPENAI');
    expect(text).toBe('The third word is not the name of an environment variable (capital letters, digits and underscores).');
  });

  it('a built-in provider at its own address is approved already: nothing is written, and it cannot be revoked', async () => {
    const run = io();
    expect(await runKeysCommand(['approve', 'openai', 'https://api.openai.com/v1', 'OPENAI_API_KEY'], run.io)).toBe(0);
    expect(run.out[0]).toMatch(/^Already approved without asking: openai https:\/\/api\.openai\.com OPENAI_API_KEY/);
    expect(listApprovedEnvKeys()).toEqual([]);
    const again = io();
    expect(await runKeysCommand(['revoke', 'openai', 'https://api.openai.com', 'OPENAI_API_KEY'], again.io)).toBe(1);
    expect(again.err[0]).toMatch(/needs no approval and cannot be revoked/);
  });

  it('revoke removes exactly that triple; a triple that was never approved changes nothing', async () => {
    await runKeysCommand(['approve', 'openai', PROXY, 'OPENAI_API_KEY'], io().io);
    await runKeysCommand(['approve', 'z.ai', PROXY, 'ZHIPUAI_API_KEY'], io().io);
    const none = io();
    expect(await runKeysCommand(['revoke', 'openai', 'http://other.example.test', 'OPENAI_API_KEY'], none.io)).toBe(1);
    expect(listApprovedEnvKeys()).toHaveLength(2);
    const run = io();
    expect(await runKeysCommand(['revoke', 'openai', PROXY, 'OPENAI_API_KEY'], run.io)).toBe(0);
    expect(run.out).toEqual([`Revoked: openai ${PROXY} OPENAI_API_KEY`]);
    expect(listApprovedEnvKeys()).toEqual([{ id: 'z.ai', origin: PROXY, variable: 'ZHIPUAI_API_KEY' }]);
    process.env.OPENAI_API_KEY = SECRET;
    expect(getApiKey('openai', PROXY)).toBe('');
  });

  it('refuses to write when the session cannot save settings (a throw-away configuration), and the approvals there are not read', async () => {
    store.kind = 'ephemeral';
    const run = io();
    expect(await runKeysCommand(['approve', 'openai', PROXY, 'OPENAI_API_KEY'], run.io)).toBe(1);
    expect(run.err).toEqual(['Nothing was changed: this session cannot save settings (the configuration folder is not writable), so an approval has nowhere to be kept.']);
    expect(config.get('approvedEnvKeys')).toEqual([]);
    // a standing approval that is in the file is not honoured either
    store.kind = 'standard';
    await runKeysCommand(['approve', 'openai', PROXY, 'OPENAI_API_KEY'], io().io);
    store.kind = 'ephemeral';
    expect(listApprovedEnvKeys()).toEqual([]);
    process.env.OPENAI_API_KEY = SECRET;
    expect(getApiKey('openai', PROXY)).toBe('');
  });

  it('list prints the approvals and, for a provider whose variable is set but not approved, the command that approves it - never a value', async () => {
    await runKeysCommand(['approve', 'z.ai', PROXY, 'ZAI_API_KEY'], io().io);
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    const run = io();
    expect(await runKeysCommand(['list'], run.io)).toBe(0);
    const text = run.out.join('\n');
    expect(text).toContain(`z.ai ${PROXY} ZAI_API_KEY`);
    expect(text).toContain(`codeep keys approve openai ${PROXY} OPENAI_API_KEY`);
    expect(text).not.toContain(SECRET);
    expect(await runKeysCommand([], io().io)).toBe(0);
  });

  it('list never prints a variable VALUE, also for an APPROVED triple whose variable is set (review K-1): the exact output is pinned, so a masked or truncated print fails too', async () => {
    // The approved line is the branch that once printed nothing but names; the variable is set to a sentinel so any print of it, whole or in part, shows.
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    await runKeysCommand(['approve', 'openai', PROXY, 'OPENAI_API_KEY'], io().io);
    const run = io();
    expect(await runKeysCommand(['list'], run.io)).toBe(0);
    expect(run.out).toEqual([
      'Approved by you (provider, address, variable):',
      `  openai ${PROXY} OPENAI_API_KEY`,
      'A built-in provider reads its own variables at its own address without approval.',
    ]);
    expect(run.err).toEqual([]);
    expect([...run.out, ...run.err].join('\n')).not.toContain(SECRET.slice(0, 8));
  });

  it('unknown words and --help print the usage', async () => {
    const run = io();
    expect(await runKeysCommand(['frobnicate'], run.io)).toBe(2);
    expect(run.err.join('\n')).toBe(`Unknown keys command.\n${KEYS_USAGE}`);
    const help = io();
    expect(await runKeysCommand(['--help'], help.io)).toBe(0);
    expect(help.out.join('\n')).toBe(KEYS_USAGE);
    expect(await runKeysCommand(['list', 'extra'], io().io)).toBe(2);
  });
});

describe('the notice at start (decisions L8, L16)', () => {
  it('names the exact command, for the ACTIVE provider and its address only, and never the value', async () => {
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    process.env.ANTHROPIC_API_KEY = 'sk-FAKE-anthropic-0123456789';
    const notice = envApprovalNotice('openai');
    expect(notice).toBe(`OPENAI_API_KEY is set but is not approved for ${PROXY}. Approve it with \`${approveCommand('openai', PROXY, 'OPENAI_API_KEY')}\`, or run /login to store a key for this address.`);
    expect(notice).not.toContain(SECRET);
    // anthropic is at its own address: approved, nothing to say; a provider with no variable set has nothing to say
    expect(envApprovalNotice('anthropic')).toBeNull();
    expect(envApprovalNotice('deepseek')).toBeNull();
  });

  it('says nothing once the triple is approved, for a provider with no address, or when no variable is set', async () => {
    expect(envApprovalNotice('openai')).toBeNull();
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    await runKeysCommand(['approve', 'openai', PROXY, 'OPENAI_API_KEY'], io().io);
    expect(envApprovalNotice('openai')).toBeNull();
    expect(envApprovalNotice('no-such-provider')).toBeNull();
    expect(envApprovalNotice('constructor')).toBeNull();
  });

  it('an approved variable is used by loadApiKey for the proxy as well (one resolver)', async () => {
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    expect(await loadApiKey('openai', PROXY)).toBe('');
    await runKeysCommand(['approve', 'openai', PROXY, 'OPENAI_API_KEY'], io().io);
    expect(await loadApiKey('openai', PROXY)).toBe(SECRET);
  });
});
